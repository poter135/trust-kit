import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, commit, git, writeFiles } from '../redgreen/helpers.mjs';
import { initProject } from '../../src/lessons/init.mjs';
import { exportLesson } from '../../src/lessons/export.mjs';
import { parseLesson } from '../../src/lessons/schema.mjs';
import { resolveStore, userStoreDir } from '../../src/lessons/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const bin = path.join(root, 'bin', 'trust-kit.mjs');

/** Runs the CLI in `cwd` with TRUST_KIT_HOME=home. */
function cli(cwd, home, ...args) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, TRUST_KIT_HOME: home } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Temp git repo (committed `files`; folder `name` when given) + temp TRUST_KIT_HOME; restores the env and cleans both up. */
function withRepo(fn, files = { 'package.json': '{}\n' }, name = undefined) {
  let repo;
  if (name) {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-named-')));
    repo = path.join(parent, name);
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
  } else repo = makeRepo();
  commit(repo, files);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-init-home-')));
  const prev = process.env.TRUST_KIT_HOME;
  process.env.TRUST_KIT_HOME = home;
  try { return fn(repo, home); } finally {
    if (prev === undefined) delete process.env.TRUST_KIT_HOME; else process.env.TRUST_KIT_HOME = prev;
    for (const d of [name ? path.dirname(repo) : repo, home]) fs.rmSync(d, { recursive: true, force: true });
  }
}

const line = (id, lesson = 'stale-main') => JSON.stringify({ v: 1, id, at: '2026-11-20T10:00:00+08:00', sessionId: 's0',
  lesson, status: 'confirmed', files: [], symptom: null });

/** A valid project lesson; `when` and the remedy condition are configurable so tests can plant strings. */
const lesson = (id, when = '改到共用設定時', condition = '兩處設定值不同即失敗') => JSON.stringify({
  version: 1, id, title: '共用設定漂移', when,
  triggers: { paths: { web: ['config/**/*.json'] }, correctionWords: ['又漂了'] },
  symptoms: ['改了一處沒改另一處'],
  remedies: [{ id: 'sync-check', strength: 'machine', supervision: 'machine', defaultMode: 'warn', condition, setup: '接在 pre-commit' }],
}, null, 2);

test('init moves user-level corrections into the repo', () => withRepo((repo, home) => {
  const before = resolveStore(repo);
  assert.equal(before.adopted, false);
  assert.equal(userStoreDir(repo), before.dir);
  writeFiles(before.dir, { 'corrections.jsonl': `${line('c-20261120-aaaa')}\n${line('c-20261120-bbbb', null)}\n` });
  writeFiles(repo, { '.trust/corrections.jsonl': line('c-20261119-cccc') }); // existing, no trailing newline

  const r = cli(repo, home, 'init');
  assert.equal(r.status, 0, r.stderr);
  const after = fs.readFileSync(path.join(repo, '.trust', 'corrections.jsonl'), 'utf8');
  assert.deepEqual(after.split('\n').filter(Boolean).map((l) => JSON.parse(l).id), ['c-20261119-cccc', 'c-20261120-aaaa', 'c-20261120-bbbb']);
  assert.ok(after.endsWith('\n'));
  assert.equal(fs.existsSync(path.join(before.dir, 'corrections.jsonl')), false, 'source file deleted');
  assert.equal(fs.readFileSync(path.join(repo, '.trust', 'lessons.json'), 'utf8'),
    '{\n  "version": 1,\n  "stack": [\n    "web"\n  ],\n  "recordQuote": false\n}\n');
  assert.match(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /^\.trust\/\.session\/$/m);
  assert.match(r.stderr, /moved 2 correction/);
  assert.equal(resolveStore(repo).adopted, true);
}));

test('init twice does not overwrite settings', () => withRepo((repo) => {
  const first = initProject(repo);
  assert.deepEqual(first, { created: ['.trust/', '.trust/lessons.json'], moved: 0 });
  const file = path.join(repo, '.trust', 'lessons.json');
  const custom = '{ "version": 1, "stack": ["flutter"], "disabled": ["stale-main"] }\n';
  fs.writeFileSync(file, custom);
  const second = initProject(repo);
  assert.deepEqual(second, { created: [], moved: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), custom);
  assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8').match(/\.trust\/\.session\//g).length, 1);
  // .gitattributes: the corrections log merges as a union, line added once and existing content kept.
  const attrs = fs.readFileSync(path.join(repo, '.gitattributes'), 'utf8');
  assert.equal(attrs, '.trust/corrections.jsonl merge=union\n');
  fs.writeFileSync(path.join(repo, '.gitattributes'), '*.png binary');
  initProject(repo);
  initProject(repo);
  assert.equal(fs.readFileSync(path.join(repo, '.gitattributes'), 'utf8'), '*.png binary\n.trust/corrections.jsonl merge=union\n');
}));

test('init outside a git repository exits 1 and writes nothing', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-nogit-')));
  try {
    const r = cli(dir, dir, 'init');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not inside a git repository/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('export flags the repo folder name', () => withRepo((repo, home) => {
  const folder = path.basename(repo);
  writeFiles(repo, { '.trust/lessons/config-drift.json': lesson('config-drift', `改到 ${folder} 的共用設定時`) });
  const { problems } = exportLesson({ repoRoot: repo, id: 'config-drift' });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.ok(problems[0].includes(`"${folder}"`), problems[0]);

  const out = path.join(home, 'out.json');
  const r = cli(repo, home, 'lessons', 'export', 'config-drift', '--out', out);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(folder), r.stderr);
  assert.equal(fs.existsSync(out), false, 'nothing written when there are problems');

  const extra = exportLesson({ repoRoot: repo, id: 'config-drift', extraBanned: ['共用設定'] });
  assert.ok(extra.problems.some((p) => p.includes('"共用設定"')), extra.problems.join('\n'));
  const viaFlag = cli(repo, home, 'lessons', 'export', 'config-drift', '--banned', 'nothing-here,共用設定');
  assert.equal(viaFlag.status, 1);
  assert.ok(viaFlag.stderr.includes('"共用設定"'), viaFlag.stderr);
}));

test('export of a clean lesson writes a parseable file', () => withRepo((repo, home) => {
  writeFiles(repo, {
    '.trust/lessons.json': JSON.stringify({ version: 1, paths: { 'config-drift': { web: ['site-only/**'] } } }),
    '.trust/lessons/config-drift.json': lesson('config-drift'),
  });
  const res = exportLesson({ repoRoot: repo, id: 'config-drift' });
  assert.deepEqual(res.problems, []);
  assert.equal(parseLesson(res.json).id, 'config-drift');
  assert.ok(!res.json.includes('site-only'), 'project path overrides are not exported');

  const out = path.join(home, 'config-drift.json');
  const r = cli(repo, home, 'lessons', 'export', 'config-drift', '--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(parseLesson(fs.readFileSync(out, 'utf8')), parseLesson(res.json));

  const stdout = cli(repo, home, 'lessons', 'export', 'config-drift');
  assert.equal(stdout.status, 0, stdout.stderr);
  assert.equal(stdout.stdout, res.json);

  const unknown = cli(repo, home, 'lessons', 'export', 'no-such-lesson');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no-such-lesson/);
}));

test('export: a repo named web exports a lesson with triggers.paths.web cleanly', () => withRepo((repo) => {
  writeFiles(repo, { '.trust/lessons/config-drift.json': lesson('config-drift') });
  assert.deepEqual(exportLesson({ repoRoot: repo, id: 'config-drift' }).problems, []);
}, undefined, 'web'));

test('export: the folder name matches whole tokens only (app vs approval)', () => withRepo((repo) => {
  writeFiles(repo, { '.trust/lessons/config-drift.json': lesson('config-drift', 'before approval happens') });
  assert.deepEqual(exportLesson({ repoRoot: repo, id: 'config-drift' }).problems, []);
}, undefined, 'app'));

test('export: --allow clears a folder-name hit but never a BANNED one', () => withRepo((repo, home) => {
  writeFiles(repo, { '.trust/lessons/config-drift.json': lesson('config-drift', '改到共用設定時', 'acme-portal/config 與 Vwake 設定不同即失敗') });
  const r = exportLesson({ repoRoot: repo, id: 'config-drift' });
  assert.ok(r.problems.some((p) => p.includes('"acme-portal"')), r.problems.join('\n'));
  assert.ok(r.problems.some((p) => p.includes('"Vwake"')), r.problems.join('\n'));

  const allowed = exportLesson({ repoRoot: repo, id: 'config-drift', allow: ['acme-portal', 'Vwake'] });
  assert.ok(!allowed.problems.some((p) => p.includes('"acme-portal"')), allowed.problems.join('\n'));
  assert.ok(allowed.problems.some((p) => p.includes('"Vwake"')), 'BANNED cannot be allowed');

  const viaCli = cli(repo, home, 'lessons', 'export', 'config-drift', '--allow', 'acme-portal,Vwake');
  assert.equal(viaCli.status, 1);
  assert.ok(viaCli.stderr.includes('"Vwake"') && !viaCli.stderr.includes('"acme-portal"'), viaCli.stderr);

  writeFiles(repo, { '.trust/lessons/config-drift.json': lesson('config-drift', '改到共用設定時', 'acme-portal/config 不同即失敗') });
  const clean = cli(repo, home, 'lessons', 'export', 'config-drift', '--allow', 'acme-portal');
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(parseLesson(clean.stdout).id, 'config-drift');
}, undefined, 'acme-portal'));

test('init does not duplicate lines already moved (crash between append and delete)', () => withRepo((repo) => {
  const src = path.join(userStoreDir(repo), 'corrections.jsonl');
  const ref = JSON.stringify({ ref: 'c-20261120-aaaa', lesson: 'stale-main', status: 'confirmed', symptom: null });
  writeFiles(userStoreDir(repo), { 'corrections.jsonl': `${line('c-20261120-aaaa')}\n${ref}\n` });
  writeFiles(repo, { '.trust/corrections.jsonl': `${line('c-20261120-aaaa')}\n${ref}\n` }); // already appended once
  assert.equal(initProject(repo).moved, 0);
  assert.equal(fs.readFileSync(path.join(repo, '.trust', 'corrections.jsonl'), 'utf8'), `${line('c-20261120-aaaa')}\n${ref}\n`);
  assert.equal(fs.existsSync(src), false);
}));

test('init with .trust as a plain file exits 1 with a clear message', () => withRepo((repo, home) => {
  writeFiles(repo, { '.trust': 'not a dir\n' });
  const r = cli(repo, home, 'init');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\.trust exists but is not a directory/);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
}));

test('init keeps the user-level source when the target is not writable', { skip: process.getuid?.() === 0 && 'root ignores file modes' },
  () => withRepo((repo) => {
    const src = path.join(userStoreDir(repo), 'corrections.jsonl');
    writeFiles(userStoreDir(repo), { 'corrections.jsonl': `${line('c-20261120-aaaa')}\n` });
    const target = path.join(repo, '.trust', 'corrections.jsonl');
    writeFiles(repo, { '.trust/corrections.jsonl': `${line('c-20261119-cccc')}\n` });
    fs.chmodSync(target, 0o444);
    try {
      assert.throws(() => initProject(repo), /was kept/);
      assert.equal(fs.readFileSync(src, 'utf8'), `${line('c-20261120-aaaa')}\n`);
    } finally { fs.chmodSync(target, 0o644); }
  }));

test('export: a non-STACKS paths key is a problem and is not exempt from the folder-name check', () => withRepo((repo) => {
  const raw = JSON.parse(lesson('config-drift'));
  raw.triggers.paths = { 'acme-portal': ['src/**'] };
  writeFiles(repo, { '.trust/lessons/config-drift.json': JSON.stringify(raw, null, 2) });
  const { problems } = exportLesson({ repoRoot: repo, id: 'config-drift' });
  assert.ok(problems.some((p) => p.includes('contains "acme-portal"')), problems.join('\n'));
  assert.ok(problems.some((p) => p.includes('unknown stack key acme-portal')), problems.join('\n'));
}, undefined, 'acme-portal'));
