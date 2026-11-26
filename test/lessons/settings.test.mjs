import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadLessonSettings, parseLessonSettings, activeLessons, remedyState, verifyLessonSettings, SETTINGS_FILE,
} from '../../src/lessons/settings.mjs';
import { LessonError } from '../../src/lessons/schema.mjs';
import { ALWAYS_PROTECTED } from '../../src/config.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'trust-kit.mjs');

/** Temp dir with the given files. */
function tree(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-lessons-settings-')));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
/** Runs `fn(dir)` on a temp tree, always cleaning up. */
function withTree(files, fn) {
  const dir = tree(files);
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** A minimal valid lesson. */
const lesson = (id, { title = 't', remedies = ['screenshot-receipt'] } = {}) => JSON.stringify({
  version: 1, id, title, when: 'w',
  triggers: { paths: { web: ['**/*.html'] }, correctionWords: ['改壞'] },
  symptoms: ['s'],
  remedies: remedies.map((r) => ({ id: r, strength: 'structure', supervision: 'machine', defaultMode: 'warn', condition: 'c', setup: 's' })),
  escalation: { windowDays: 30, threshold: 2, suggest: [] },
});
const settingsJson = (o) => JSON.stringify({ version: 1, ...o });
const rulesJson = (rules) => JSON.stringify({ version: 1, rules });
const rule = (id, status) => ({ id, source: 'docs/rules.md#x', summary: 's', layer: 'machine', status,
  ...(status === 'enforced' ? { check: { runnerId: 'unit', file: 'test/x.test.mjs', testName: 'x' } } : {}) });
const FR = 'frontend-regression';
const LOCAL_FR = { [`.trust/lessons/${FR}.json`]: lesson(FR) };
const NO_LIBRARY = '/nonexistent-trust-kit-library';

test('defaults when no settings file', () => {
  withTree({ 'pubspec.yaml': 'name: x\n' }, (dir) => {
    const s = loadLessonSettings(dir);
    assert.ok(s.stack.includes('flutter'));
    assert.ok(!s.stack.includes('web'));
    assert.equal(s.recordQuote, false);
    assert.deepEqual(s.local, ['.trust/lessons/*.json']);
    assert.deepEqual(s.remedies, {});
    assert.deepEqual(s.disabled, []);
    assert.equal(s.error, undefined);
  });
  withTree({ 'public/index.html': '<p>\n' }, (dir) => assert.deepEqual(loadLessonSettings(dir).stack, ['web']));
  withTree({ 'package.json': '{}' }, (dir) => assert.deepEqual(loadLessonSettings(dir).stack, ['web']));
  withTree({ 'README.md': 'x' }, (dir) => assert.deepEqual(loadLessonSettings(dir).stack, []));
});

test('settings file values are used; omitted stack is still detected', () => {
  withTree({ 'pubspec.yaml': 'x', [SETTINGS_FILE]: settingsJson({ recordQuote: true, disabled: [FR] }) }, (dir) => {
    const s = loadLessonSettings(dir);
    assert.deepEqual(s.stack, ['flutter']);
    assert.equal(s.recordQuote, true);
    assert.deepEqual(s.disabled, [FR]);
    assert.deepEqual(s.local, ['.trust/lessons/*.json']);
  });
});

test('invalid JSON falls back to defaults with error', () => {
  withTree({ 'pubspec.yaml': 'x', [SETTINGS_FILE]: '{ not json' }, (dir) => {
    const s = loadLessonSettings(dir);
    assert.match(s.error, /lessons\.json/);
    assert.deepEqual(s.stack, ['flutter']);
    assert.equal(s.recordQuote, false);
  });
});

test('parseLessonSettings rejects bad fields with the field path', () => {
  const rejects = (o, field) => assert.throws(() => parseLessonSettings(JSON.stringify(o), 'x.json'), (e) => {
    assert.ok(e instanceof LessonError, String(e));
    assert.equal(e.field, field, e.message);
    assert.ok(e.message.startsWith(`x.json: ${field}: `), e.message);
    assert.match(e.message, /\. Fix: /);
    return true;
  });
  rejects({ version: 2 }, 'version');
  rejects({ version: 1, stack: ['ios'] }, 'stack[0]');
  rejects({ version: 1, remedies: { [FR]: { 'screenshot-receipt': { mode: 'loud' } } } }, `remedies.${FR}.screenshot-receipt.mode`);
  rejects({ version: 1, paths: { [FR]: { web: 'public/**' } } }, `paths.${FR}.web`);
  rejects({ version: 1, dismissed: { [FR]: '2026/12/01' } }, `dismissed.${FR}`);
  rejects({ version: 1, recordQuote: 'yes' }, 'recordQuote');
  rejects({ version: 1, disabeld: [] }, 'disabeld');
  // local globs stay inside the repo: no `..` segment, no absolute path.
  rejects({ version: 1, local: ['.trust/lessons/*.json', '../other/*.json'] }, 'local[1]');
  rejects({ version: 1, local: ['.trust/../../x/*.json'] }, 'local[0]');
  rejects({ version: 1, local: ['/etc/*.json'] }, 'local[0]');
  assert.deepEqual(parseLessonSettings(JSON.stringify({ version: 1, local: ['docs/..lessons/*.json'] }), 'x').local, ['docs/..lessons/*.json']);
});

test('verify: invalid settings file fails with the field path', () => {
  withTree({ [SETTINGS_FILE]: settingsJson({ recordQuote: 'yes' }) }, (dir) => {
    const problems = verifyLessonSettings({ repoRoot: dir, libraryDir: NO_LIBRARY });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /lessons\.json: recordQuote: /);
  });
});

test('verify: enforce without rule is a problem', () => {
  withTree({ ...LOCAL_FR, [SETTINGS_FILE]: settingsJson({ remedies: { [FR]: { 'screenshot-receipt': { mode: 'enforce' } } } }) }, (dir) => {
    const problems = verifyLessonSettings({ repoRoot: dir, libraryDir: NO_LIBRARY });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /frontend-regression\.screenshot-receipt/);
    assert.match(problems[0], /rule/);
  });
});

test('verify: rule must exist and be enforced in .trust/rules.json', () => {
  const remedies = { [FR]: { 'screenshot-receipt': { mode: 'warn', rule: 'WA-1' } } };
  withTree({ ...LOCAL_FR, [SETTINGS_FILE]: settingsJson({ remedies }), '.trust/rules.json': rulesJson([rule('WA-1', 'prose')]) }, (dir) => {
    const problems = verifyLessonSettings({ repoRoot: dir, libraryDir: NO_LIBRARY });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /WA-1/);
    assert.match(problems[0], /enforced/);
  });
  withTree({ ...LOCAL_FR, [SETTINGS_FILE]: settingsJson({ remedies }) }, (dir) => {
    const problems = verifyLessonSettings({ repoRoot: dir, libraryDir: NO_LIBRARY });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /WA-1/);
    assert.match(problems[0], /rules\.json/);
  });
});

test('verify: unknown lesson or remedy id', () => {
  const s = settingsJson({
    remedies: { [FR]: { 'no-such-remedy': { mode: 'off' } }, 'no-such-lesson': { x: { mode: 'off' } } },
    disabled: ['ghost-lesson'],
  });
  withTree({ ...LOCAL_FR, [SETTINGS_FILE]: s }, (dir) => {
    const problems = verifyLessonSettings({ repoRoot: dir, libraryDir: NO_LIBRARY });
    assert.equal(problems.length, 3, problems.join('\n'));
    assert.ok(problems.some((p) => /no-such-remedy/.test(p)));
    assert.ok(problems.some((p) => /no-such-lesson/.test(p)));
    assert.ok(problems.some((p) => /ghost-lesson/.test(p)));
  });
});

test('verify: passes with matching enforced rule', () => {
  const files = {
    ...LOCAL_FR,
    [SETTINGS_FILE]: settingsJson({ remedies: { [FR]: { 'screenshot-receipt': { mode: 'enforce', rule: 'WA-1' } } } }),
    '.trust/rules.json': rulesJson([rule('WA-1', 'enforced')]),
  };
  withTree(files, (dir) => {
    assert.deepEqual(verifyLessonSettings({ repoRoot: dir, libraryDir: NO_LIBRARY }), []);
    const r = spawnSync(process.execPath, [bin, 'lessons', 'verify', '--root', dir], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
});

test('CLI lessons verify: prints each problem, exit 1; unknown action exit 2', () => {
  withTree({ ...LOCAL_FR, [SETTINGS_FILE]: settingsJson({ remedies: { [FR]: { 'screenshot-receipt': { mode: 'enforce' } } } }) }, (dir) => {
    const r = spawnSync(process.execPath, [bin, 'lessons', 'verify', '--root', dir], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /frontend-regression\.screenshot-receipt/);
    const u = spawnSync(process.execPath, [bin, 'lessons', 'frobnicate', '--root', dir], { encoding: 'utf8' });
    assert.equal(u.status, 2);
    assert.match(u.stderr, /verify/);
  });
});

test('local lesson overrides library lesson with same id', () => {
  const lib = tree({ [`${FR}.json`]: lesson(FR, { title: 'library' }), 'other.json': lesson('other') });
  try {
    withTree({ [`.trust/lessons/${FR}.json`]: lesson(FR, { title: 'project' }) }, (dir) => {
      const got = activeLessons({ repoRoot: dir, settings: loadLessonSettings(dir), libraryDir: lib });
      assert.deepEqual(got.map((l) => [l.id, l.title]), [[FR, 'project'], ['other', 't']]);
    });
  } finally {
    fs.rmSync(lib, { recursive: true, force: true });
  }
});

test('disabled lessons are excluded', () => {
  const lib = tree({ [`${FR}.json`]: lesson(FR), 'other.json': lesson('other') });
  try {
    withTree({ [SETTINGS_FILE]: settingsJson({ disabled: [FR] }) }, (dir) => {
      const got = activeLessons({ repoRoot: dir, settings: loadLessonSettings(dir), libraryDir: lib });
      assert.deepEqual(got.map((l) => l.id), ['other']);
    });
  } finally {
    fs.rmSync(lib, { recursive: true, force: true });
  }
});

test('remedyState: configured entry vs unconfigured', () => {
  const s = parseLessonSettings(settingsJson({ remedies: { [FR]: { 'screenshot-receipt': { mode: 'enforce', rule: 'WA-1' } } } }), 'x');
  assert.deepEqual(remedyState(s, FR, 'screenshot-receipt'), { mode: 'enforce', rule: 'WA-1', configured: true });
  assert.deepEqual(remedyState(s, FR, 'layout-matrix'), { mode: 'off', configured: false });
  assert.deepEqual(remedyState(s, 'other', 'x'), { mode: 'off', configured: false });
});

test('.trust/lessons.json is always protected', () => {
  assert.ok(ALWAYS_PROTECTED.includes('.trust/lessons.json'));
});
