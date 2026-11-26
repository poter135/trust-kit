import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, commit, writeFiles } from '../redgreen/helpers.mjs';
import { parseCandidate, verifyCandidates, decideCandidate } from '../../src/lessons/candidates.mjs';
import { LessonError } from '../../src/lessons/schema.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'trust-kit.mjs');

/** Runs the CLI in `cwd` with TRUST_KIT_HOME=home. */
function cli(cwd, home, ...args) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, TRUST_KIT_HOME: home } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Temp git repo with committed `files` + temp TRUST_KIT_HOME; restores the env and cleans both up. */
function withRepo(files, fn) {
  const repo = makeRepo();
  commit(repo, { 'package.json': '{}\n', ...files });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-cand-home-')));
  const prev = process.env.TRUST_KIT_HOME;
  process.env.TRUST_KIT_HOME = home;
  try { return fn(repo, home); } finally {
    if (prev === undefined) delete process.env.TRUST_KIT_HOME; else process.env.TRUST_KIT_HOME = prev;
    for (const d of [repo, home]) fs.rmSync(d, { recursive: true, force: true });
  }
}

/** The spec §8.7 example, with overrides. */
const example = (o = {}) => ({
  format: 'trust-kit/candidate@1',
  id: 'cand-20261126-ui-copy-drift',
  source: { tool: 'pstack/correct', version: '0123456789ab', report: 'reports/correct.md' },
  summary: '改了行為沒有連帶改各語系文案',
  occurrences: 3,
  evidence: [{ correction: 'c-20261120-ab12' }, { session: '1a2b3c4d', date: '2026-11-21' }],
  matchesLesson: null,
  proposed: { layer: 'machine', supervision: 'machine', check: 'l10n 字串與程式常數比對 lint', condition: '程式常數在各語系檔都有對應字串' },
  decision: null,
  ...o,
});
const text = (o) => JSON.stringify(example(o), null, 2);
const corrections = (...ids) => ids.map((id) => JSON.stringify({ v: 1, id, at: '2026-11-20T10:00:00+08:00', sessionId: 's0',
  lesson: null, status: 'confirmed', files: [], symptom: null })).join('\n') + '\n';

test('parses the spec example', () => {
  const c = parseCandidate(text(), 'x.json');
  assert.equal(c.id, 'cand-20261126-ui-copy-drift');
  assert.equal(c.occurrences, 3);
  assert.equal(c.evidence.length, 2);
  assert.equal(c.proposed.layer, 'machine');
  assert.equal(c.decision, null);
  const manual = parseCandidate(text({ source: { tool: 'manual' } }), 'x.json');
  assert.equal(manual.source.tool, 'manual');
});

test('occurrences 1 is rejected with field path', () => {
  assert.throws(() => parseCandidate(text({ occurrences: 1 }), 'x.json'),
    (e) => e instanceof LessonError && e.field === 'occurrences' && /^x\.json: occurrences: /.test(e.message));
  assert.throws(() => parseCandidate(text({ evidence: [{ correction: 'c-20261120-ab12' }] }), 'x.json'),
    (e) => e instanceof LessonError && e.field === 'evidence');
  assert.throws(() => parseCandidate(text({ evidence: [{ correction: 'c-20261120-ab12' }, { session: 'abc' }] }), 'x.json'),
    (e) => e instanceof LessonError && e.field === 'evidence[1]');
  assert.throws(() => parseCandidate(text({ proposed: { layer: 'machine', supervision: 'machine', condition: ' ' } }), 'x.json'),
    (e) => e instanceof LessonError && e.field === 'proposed.condition');
  assert.throws(() => parseCandidate(text({ proposed: { layer: 'lint', supervision: 'machine', condition: 'c' } }), 'x.json'),
    (e) => e instanceof LessonError && e.field === 'proposed.layer');
  assert.throws(() => parseCandidate(text({ id: 'ui-copy-drift' }), 'x.json'), (e) => e instanceof LessonError && e.field === 'id');
  assert.throws(() => parseCandidate(text({ decision: 'maybe' }), 'x.json'), (e) => e instanceof LessonError && e.field === 'decision');
  assert.throws(() => parseCandidate('{', 'x.json'), (e) => e instanceof LessonError && e.field === '(root)');
});

test('unknown source.tool rejected', () => {
  assert.throws(() => parseCandidate(text({ source: { tool: 'other/miner' } }), 'x.json'),
    (e) => e instanceof LessonError && e.field === 'source.tool' && /pstack\/correct, manual/.test(e.message));
});

test('evidence correction id must exist in corrections log', () => withRepo({
  '.trust/corrections.jsonl': corrections('c-20261120-ab12'),
  '.trust/candidates/cand-20261126-ui-copy-drift.json': text(),
  '.trust/candidates/cand-20261126-other.json': text({ id: 'cand-20261126-other',
    evidence: [{ correction: 'c-20261120-ab12' }, { correction: 'c-20261121-ffff' }] }),
}, (repo) => {
  const problems = verifyCandidates({ repoRoot: repo });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /cand-20261126-other\.json: evidence\[1\]\.correction: unknown correction id "c-20261121-ffff"/);
}));

test('matchesLesson must be an active lesson id', () => withRepo({
  '.trust/corrections.jsonl': corrections('c-20261120-ab12'),
  '.trust/lessons.json': JSON.stringify({ version: 1, disabled: ['stale-facts'] }),
  '.trust/candidates/cand-20261126-a.json': text({ id: 'cand-20261126-a', matchesLesson: 'frontend-regression' }),
  '.trust/candidates/cand-20261126-b.json': text({ id: 'cand-20261126-b', matchesLesson: 'no-such-lesson' }),
  '.trust/candidates/cand-20261126-c.json': text({ id: 'cand-20261126-c', matchesLesson: 'stale-facts' }),
}, (repo) => {
  const problems = verifyCandidates({ repoRoot: repo });
  assert.equal(problems.length, 2, problems.join('\n'));
  assert.match(problems[0], /cand-20261126-b\.json: matchesLesson: unknown lesson id "no-such-lesson"/);
  assert.match(problems[1], /cand-20261126-c\.json: matchesLesson: unknown lesson id "stale-facts"/);
}));

test('file name must be <id>.json', () => withRepo({
  '.trust/corrections.jsonl': corrections('c-20261120-ab12'),
  '.trust/candidates/wrong.json': text(),
}, (repo) => {
  assert.match(verifyCandidates({ repoRoot: repo }).join('\n'), /wrong\.json: id: .*cand-20261126-ui-copy-drift\.json/);
}));

test('decide writes decision and date', () => withRepo({
  '.trust/corrections.jsonl': corrections('c-20261120-ab12'),
  '.trust/candidates/cand-20261126-ui-copy-drift.json': text(),
}, (repo) => {
  const file = path.join(repo, '.trust/candidates/cand-20261126-ui-copy-drift.json');
  const hint = decideCandidate(repo, 'cand-20261126-ui-copy-drift', 'accepted', '2026-11-27');
  const written = fs.readFileSync(file, 'utf8');
  assert.ok(written.endsWith('}\n'));
  assert.deepEqual(JSON.parse(written), { ...example(), decision: 'accepted', decidedAt: '2026-11-27' });
  assert.equal(written, `${JSON.stringify({ ...example(), decision: 'accepted', decidedAt: '2026-11-27' }, null, 2)}\n`);
  assert.match(hint, /\.trust\/lessons\/cand-20261126-ui-copy-drift\.json/);
  assert.deepEqual(verifyCandidates({ repoRoot: repo }), []);

  assert.throws(() => decideCandidate(repo, 'cand-20261126-ui-copy-drift', 'rejected', '2026-11-28'),
    (e) => e instanceof LessonError && /already decided "accepted" on 2026-11-27/.test(e.message) && /--force/.test(e.message));
  assert.equal(fs.readFileSync(file, 'utf8'), written);
  const again = decideCandidate(repo, 'cand-20261126-ui-copy-drift', 'rejected', '2026-11-28', { force: true });
  assert.equal(again, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...example(), decision: 'rejected', decidedAt: '2026-11-28' });

  assert.throws(() => decideCandidate(repo, 'cand-20261126-missing', 'accepted', '2026-11-27'),
    (e) => e instanceof LessonError && /cand-20261126-missing\.json/.test(e.message));
}));

test('decide rejects an id that is not cand-YYYYMMDD-<slug> before touching the file system', () => withRepo({
  'trust.config.json': '{}\n',
  '.trust/x.json': '{"keep":true}\n',
}, (repo, home) => {
  for (const id of ['../x', 'cand-20261126-../../x', 'CAND-1']) {
    assert.throws(() => decideCandidate(repo, id, 'accepted', '2026-11-27'),
      (e) => e instanceof LessonError && e.field === 'id' && /cand-YYYYMMDD-<slug>/.test(e.message), id);
  }
  const r = cli(repo, home, 'candidates', 'decide', '../x', '--accept');
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /: id: /);
  assert.equal(fs.readFileSync(path.join(repo, '.trust', 'x.json'), 'utf8'), '{"keep":true}\n');
}));

test('decide refuses in a repo that has not adopted trust-kit', () => withRepo({}, (repo, home) => {
  assert.throws(() => decideCandidate(repo, 'cand-20261126-ui-copy-drift', 'accepted', '2026-11-27'),
    (e) => e instanceof LessonError && /trust-kit init/.test(e.message));
  const r = cli(repo, home, 'candidates', 'decide', 'cand-20261126-ui-copy-drift', '--accept');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /trust-kit init/);
  assert.equal(fs.existsSync(path.join(repo, '.trust')), false);
}));

test('CLI verify exit 1 lists problems', () => withRepo({
  '.trust/corrections.jsonl': corrections('c-20261120-ab12'),
  '.trust/candidates/cand-20261126-ui-copy-drift.json': text(),
  '.trust/candidates/cand-20261126-bad.json': text({ id: 'cand-20261126-bad', occurrences: 1 }),
  '.trust/candidates/cand-20261126-gone.json': text({ id: 'cand-20261126-gone',
    evidence: [{ correction: 'c-20261101-0000' }, { session: 'abcd1234', date: '2026-11-02' }] }),
}, (repo, home) => {
  const r = cli(repo, home, 'candidates', 'verify');
  assert.equal(r.status, 1, r.stderr);
  const lines = r.stderr.split('\n').filter((l) => l.startsWith('✗ '));
  assert.equal(lines.length, 2, r.stderr);
  assert.match(lines[0], /cand-20261126-bad\.json: occurrences: /);
  assert.match(lines[1], /cand-20261126-gone\.json: evidence\[0\]\.correction: unknown correction id/);
  assert.match(r.stderr, /candidates verify: 2 problem\(s\)/);
}));

test('CLI verify with no candidates exits 0; decide marks a candidate', () => withRepo({
  '.trust/corrections.jsonl': corrections('c-20261120-ab12'),
}, (repo, home) => {
  const none = cli(repo, home, 'candidates', 'verify');
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stderr + none.stdout, /no candidates/);

  writeFiles(repo, { '.trust/candidates/cand-20261126-ui-copy-drift.json': text({ matchesLesson: 'frontend-regression' }) });
  assert.equal(cli(repo, home, 'candidates', 'verify').status, 0);
  const usage = cli(repo, home, 'candidates', 'decide', 'cand-20261126-ui-copy-drift');
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /--accept\|--reject/);
  const d = cli(repo, home, 'candidates', 'decide', 'cand-20261126-ui-copy-drift', '--reject');
  assert.equal(d.status, 0, d.stderr);
  const saved = JSON.parse(fs.readFileSync(path.join(repo, '.trust/candidates/cand-20261126-ui-copy-drift.json'), 'utf8'));
  assert.equal(saved.decision, 'rejected');
  assert.match(saved.decidedAt, /^\d{4}-\d{2}-\d{2}$/);
  const twice = cli(repo, home, 'candidates', 'decide', 'cand-20261126-ui-copy-drift', '--accept');
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /already decided "rejected"/);
  const forced = cli(repo, home, 'candidates', 'decide', 'cand-20261126-ui-copy-drift', '--accept', '--force');
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stderr, /frontend-regression/);
}));
