import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lessonStatus, unclassifiedCount, unclassifiedHint } from '../../src/lessons/status.mjs';
import { loadLibrary, LIBRARY_DIR } from '../../src/lessons/library.mjs';
import { parseLessonSettings, SETTINGS_FILE } from '../../src/lessons/settings.mjs';
import { writeSession } from '../../src/lessons/store.mjs';
import { makeRepo, commit } from '../redgreen/helpers.mjs';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'trust-kit.mjs');
const lessons = loadLibrary(LIBRARY_DIR);
const now = new Date('2026-12-01T00:00:00+08:00');
const settingsOf = (o = {}) => parseLessonSettings(JSON.stringify({ version: 1, stack: ['web'], ...o }), 'test');
let n = 0;
/** A correction; `daysAgo` is relative to `now`. */
const corr = ({ lesson = 'frontend-regression', status = 'confirmed', daysAgo = 1, symptom = null } = {}) => ({
  v: 1, id: `c-20261130-${(n++).toString(16).padStart(4, '0')}`, sessionId: 's', files: [], lesson, status, symptom,
  at: new Date(now.getTime() - daysAgo * 86400000).toISOString(),
});
const statusOf = (corrections, settings = settingsOf(), id = 'frontend-regression') =>
  /** @type {import('../../src/lessons/status.mjs').LessonStatus} */ (
    lessonStatus({ lessons, settings, corrections, now }).find((s) => s.id === id));

test('two confirmed in 30 days suggest receipt enforce', () => {
  const s = statusOf([corr({ daysAgo: 2 }), corr({ daysAgo: 29 })]);
  assert.equal(s.title, '前端改壞');
  assert.equal(s.confirmedInWindow, 2);
  assert.equal(s.recentError, true);
  assert.deepEqual(s.suggestions, [{ remedy: 'screenshot-receipt', to: 'enforce' }]);
  assert.equal(lessonStatus({ lessons, settings: settingsOf(), corrections: [], now }).length, lessons.length);
});

test('one confirmed suggests nothing; a correction outside the window does not count', () => {
  const s = statusOf([corr({ daysAgo: 2 }), corr({ daysAgo: 31 })]);
  assert.equal(s.confirmedInWindow, 1);
  assert.equal(s.recentError, true);
  assert.deepEqual(s.suggestions, []);
});

test('unconfirmed does not count', () => {
  const s = statusOf([corr({ status: 'unconfirmed' }), corr({ status: 'unconfirmed' }), corr({ status: 'dismissed' }),
    corr({ lesson: 'stale-main' }), corr({ lesson: null })]);
  assert.equal(s.confirmedInWindow, 0);
  assert.equal(s.recentError, false);
  assert.deepEqual(s.suggestions, []);
});

test('ifSymptom: layout-matrix only when a symptom mentions 溢出', () => {
  const plain = statusOf([corr(), corr()]);
  assert.ok(!plain.suggestions.some((x) => x.remedy === 'layout-matrix'));
  const old = statusOf([corr(), corr(), corr({ daysAgo: 40, symptom: '日文溢出' })]);
  assert.ok(!old.suggestions.some((x) => x.remedy === 'layout-matrix'), 'out-of-window symptom ignored');
  const unconf = statusOf([corr(), corr(), corr({ status: 'unconfirmed', symptom: '日文溢出' })]);
  assert.ok(!unconf.suggestions.some((x) => x.remedy === 'layout-matrix'), 'unconfirmed symptom ignored');
  const hit = statusOf([corr(), corr({ symptom: '日文按鈕溢出' })]);
  assert.deepEqual(hit.suggestions, [{ remedy: 'screenshot-receipt', to: 'enforce' }, { remedy: 'layout-matrix', to: 'warn' }]);
});

test('suggestions skip remedies already at or above the target mode', () => {
  const settings = settingsOf({ remedies: { 'frontend-regression': {
    'screenshot-receipt': { mode: 'enforce', rule: 'R1' }, 'layout-matrix': { mode: 'warn', rule: 'R2' } } } });
  assert.deepEqual(statusOf([corr(), corr({ symptom: '溢出' })], settings).suggestions, []);
  const warnOnly = settingsOf({ remedies: { 'frontend-regression': { 'screenshot-receipt': { mode: 'warn', rule: 'R1' } } } });
  assert.deepEqual(statusOf([corr(), corr()], warnOnly).suggestions, [{ remedy: 'screenshot-receipt', to: 'enforce' }]);
});

test('dismissed until future clears suggestions; a past date does not', () => {
  const cs = [corr(), corr()];
  assert.deepEqual(statusOf(cs, settingsOf({ dismissed: { 'frontend-regression': '2026-12-31' } })).suggestions, []);
  assert.equal(statusOf(cs, settingsOf({ dismissed: { 'frontend-regression': '2026-11-01' } })).suggestions.length, 1);
});

test('no confirmed in 90 days with an active remedy is relaxable', () => {
  const on = settingsOf({ remedies: { 'frontend-regression': { 'screenshot-receipt': { mode: 'warn', rule: 'R1' } } } });
  assert.equal(statusOf([corr({ daysAgo: 100 }), corr({ status: 'unconfirmed' })], on).relaxable, true);
  assert.equal(statusOf([corr({ daysAgo: 60 })], on).relaxable, false);
  assert.equal(statusOf([], settingsOf()).relaxable, false, 'nothing to relax when every remedy is off');
});

test('guardian is machine when an enforce machine remedy exists', () => {
  const remedies = (r) => settingsOf({ remedies: { 'frontend-regression': r } });
  assert.equal(statusOf([], remedies({ 'screenshot-receipt': { mode: 'enforce', rule: 'R1' } })).guardian, 'machine');
  assert.equal(statusOf([], remedies({ 'screenshot-receipt': { mode: 'warn', rule: 'R1' } })).guardian, 'none');
  assert.equal(statusOf([], remedies({ 'screenshot-receipt': { mode: 'warn', rule: 'R1' }, 'design-reference': { mode: 'warn', rule: 'R2' } })).guardian, 'reviewer');
  assert.equal(statusOf([], remedies({ 'screenshot-receipt': { mode: 'enforce', rule: 'R1' }, 'design-reference': { mode: 'warn', rule: 'R2' } })).guardian, 'machine');
  assert.equal(statusOf([], remedies({ 'screenshot-receipt': { mode: 'enforce', rule: 'R1' }, 'snapshot-compare': { mode: 'warn', rule: 'R3' } })).guardian, 'human');
});

test('guardian is none when all off', () => {
  assert.equal(statusOf([]).guardian, 'none');
  assert.equal(statusOf([], settingsOf({ remedies: { 'frontend-regression': { 'snapshot-compare': { mode: 'off' } } } })).guardian, 'none');
});

test('unclassifiedCount counts confirmed corrections without a lesson, any age', () => {
  assert.equal(unclassifiedCount([corr({ lesson: null }), corr({ lesson: null, daysAgo: 400 }), corr({ lesson: null, status: 'unconfirmed' }),
    corr({ lesson: null, status: 'dismissed' }), corr()]), 2);
  assert.equal(unclassifiedHint(3), '有 3 筆未歸類糾正。可安裝 pstack 的 correct 分析（見 trust-kit README），或請 Claude 依紀錄手動起草候選檔');
});

/** Adopted temp git repo (web stack); runs the CLI in it. */
function withRepo(fn, files = { 'trust.config.json': '{}\n', 'package.json': '{}\n' }) {
  const repo = makeRepo();
  commit(repo, files);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-home-')));
  const run = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, TRUST_KIT_HOME: home } });
  try { return fn({ repo, run, home }); } finally {
    for (const d of [repo, home]) fs.rmSync(d, { recursive: true, force: true });
  }
}
const readSettings = (repo) => fs.readFileSync(path.join(repo, SETTINGS_FILE), 'utf8');

test('lessons set writes the file and verify failure exits 1', () => withRepo(({ repo, run }) => {
  fs.mkdirSync(path.join(repo, '.trust'), { recursive: true });
  fs.writeFileSync(path.join(repo, SETTINGS_FILE), JSON.stringify({ version: 1, stack: ['web'], recordQuote: true }));
  const before = readSettings(repo);
  const r = run(['lessons', 'set', 'frontend-regression', 'screenshot-receipt', '--mode', 'enforce', '--rule', 'R-NOPE']);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /R-NOPE/);
  assert.equal(readSettings(repo), before, 'an invalid rule must not be written');
  fs.writeFileSync(path.join(repo, '.trust', 'rules.json'), JSON.stringify({ version: 1, rules: [
    { id: 'R-UI', source: 'docs/rules.md#ui', summary: 's', layer: 'machine', status: 'enforced', check: { runnerId: 'unit', file: 'test/x.test.mjs', testName: 'x' } }] }));
  const ok = run(['lessons', 'set', 'frontend-regression', 'screenshot-receipt', '--mode', 'enforce', '--rule', 'R-UI']);
  assert.equal(ok.status, 0, ok.stderr);
  const text = readSettings(repo);
  assert.deepEqual(JSON.parse(text), { version: 1, stack: ['web'], recordQuote: true,
    remedies: { 'frontend-regression': { 'screenshot-receipt': { mode: 'enforce', rule: 'R-UI' } } } });
  assert.ok(text.startsWith('{\n  "version": 1,') && text.endsWith('}\n'), text);
  const off = run(['lessons', 'set', 'frontend-regression', 'screenshot-receipt', '--mode', 'off']);
  assert.equal(off.status, 0, off.stderr);
  assert.deepEqual(JSON.parse(readSettings(repo)).remedies, { 'frontend-regression': { 'screenshot-receipt': { mode: 'off', rule: 'R-UI' } } });
  // typo lesson or remedy id, warn without any rule: exit 1, file unchanged.
  const kept = readSettings(repo);
  for (const [args, re] of [
    [['frontend-regresion', 'screenshot-receipt', '--mode', 'off'], /unknown lesson id "frontend-regresion"/],
    [['frontend-regression', 'screenshot-reciept', '--mode', 'off'], /unknown remedy id "screenshot-reciept"/],
    [['stale-main', 'behind-warning', '--mode', 'warn'], /has no "rule"/],
  ]) {
    const t = run(['lessons', 'set', ...args]);
    assert.equal(t.status, 1, t.stderr);
    assert.match(t.stderr, re);
    assert.equal(readSettings(repo), kept, args.join(' '));
  }
  const bad = run(['lessons', 'set', 'frontend-regression', 'screenshot-receipt', '--mode', 'loud']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /loud/);
}));

test('lessons set and dismiss create the file in an adopted repo, refuse in a non-adopted one', () => {
  withRepo(({ repo, run }) => {
    const r = run(['lessons', 'dismiss', 'frontend-regression', '--until', '2026-12-31']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readSettings(repo)), { version: 1, dismissed: { 'frontend-regression': '2026-12-31' } });
    const bad = run(['lessons', 'dismiss', 'frontend-regression', '--until', 'next week']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /YYYY-MM-DD/);
    const kept = readSettings(repo);
    for (const [args, re] of [[['no-such-lesson', '--until', '2026-12-31'], /unknown lesson id "no-such-lesson"/],
      [['frontend-regression', '--until', '2026-13-45'], /2026-13-45/]]) {
      const t = run(['lessons', 'dismiss', ...args]);
      assert.equal(t.status, 1, t.stderr);
      assert.match(t.stderr, re);
      assert.equal(readSettings(repo), kept, args.join(' '));
    }
  });
  withRepo(({ repo, run }) => {
    for (const args of [['lessons', 'set', 'frontend-regression', 'screenshot-receipt', '--mode', 'off'],
      ['lessons', 'dismiss', 'frontend-regression', '--until', '2026-12-31']]) {
      const r = run(args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /trust-kit init/);
    }
    assert.equal(fs.existsSync(path.join(repo, '.trust')), false);
  }, { 'package.json': '{}\n' });
});

test('.trust as a plain file: set, dismiss and candidates decide refuse with a clear message', () => withRepo(({ repo, run }) => {
  for (const args of [['lessons', 'set', 'frontend-regression', 'screenshot-receipt', '--mode', 'off'],
    ['lessons', 'dismiss', 'frontend-regression', '--until', '2026-12-31'],
    ['candidates', 'decide', 'cand-20261126-x', '--accept']]) {
    const r = run(args);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /\.trust exists but is not a directory/, args.join(' '));
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  }
  assert.equal(fs.readFileSync(path.join(repo, '.trust'), 'utf8'), 'not a dir\n');
}, { 'trust.config.json': '{}\n', 'package.json': '{}\n', '.trust': 'not a dir\n' }));

test('lessons verify from a subdirectory checks the repo root', () => withRepo(({ repo }) => {
  fs.mkdirSync(path.join(repo, '.trust'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'sub', 'deeper'), { recursive: true });
  fs.writeFileSync(path.join(repo, SETTINGS_FILE), JSON.stringify({ version: 1, disabled: ['no-such-lesson'] }));
  const r = spawnSync(process.execPath, [bin, 'lessons', 'verify'], { cwd: path.join(repo, 'sub', 'deeper'), encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /no-such-lesson/);
}));

test('lessons check lists lessons touched this session', () => withRepo(({ repo, run }) => {
  fs.mkdirSync(path.join(repo, '.trust'), { recursive: true });
  fs.writeFileSync(path.join(repo, SETTINGS_FILE), JSON.stringify({ version: 1,
    remedies: { 'frontend-regression': { 'screenshot-receipt': { mode: 'warn', rule: 'R1' } } } }));
  writeSession({ repoRoot: repo, adopted: true, dir: path.join(repo, '.trust') }, 'sess-1',
    { reminded: [], touched: ['public/style.css'], commands: ['ls'], wrote: false });
  run(['corrections', 'add', '--lesson', 'frontend-regression']);
  run(['corrections', 'add', '--lesson', 'frontend-regression']);
  const r = run(['lessons', 'check', '--session', 'sess-1']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /frontend-regression/);
  assert.match(r.stdout, /screenshot-receipt（warn，R1）/);
  assert.match(r.stdout, /screenshot-receipt → enforce/);
  assert.doesNotMatch(r.stdout, /unverified-done|stale-main|stale-facts/);
  const none = run(['lessons', 'check', '--session', 'nobody']);
  assert.equal(none.status, 0);
  assert.doesNotMatch(none.stdout, /frontend-regression/);
  assert.match(none.stdout, /沒有這個 session 的紀錄：可能尚未編輯或觸發任何條目/);
  assert.doesNotMatch(none.stdout, /triggered no lessons/);
  // a session with state but no triggered lesson still says so plainly.
  writeSession({ repoRoot: repo, adopted: true, dir: path.join(repo, '.trust') }, 'sess-2',
    { reminded: [], touched: [], commands: ['ls'], wrote: false });
  assert.match(run(['lessons', 'check', '--session', 'sess-2']).stdout, /this session triggered no lessons/);
  const badId = run(['lessons', 'check', '--session', '../x']);
  assert.equal(badId.status, 0);
  assert.match(badId.stderr, /session id/);
}));

test('two unclassified confirmed corrections print the mining hint', () => withRepo(({ run }) => {
  run(['corrections', 'add', '--lesson', 'none']);
  run(['corrections', 'add', '--lesson', 'none']);
  const r = run(['lessons', 'status']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /frontend-regression/);
  assert.ok(r.stdout.includes(unclassifiedHint(2)), r.stdout);
  const j = run(['lessons', 'status', '--json']);
  assert.equal(j.status, 0, j.stderr);
  const arr = JSON.parse(j.stdout);
  assert.ok(Array.isArray(arr) && arr.some((s) => s.id === 'frontend-regression' && s.guardian === 'none'));
}));

test('one unclassified correction prints nothing', () => withRepo(({ run }) => {
  run(['corrections', 'add', '--lesson', 'none']);
  const r = run(['lessons', 'status']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /未歸類/);
}));
