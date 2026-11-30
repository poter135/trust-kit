import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { triggeredLessons, splitCommand, toRelPosix, reminderText } from '../../src/lessons/match.mjs';
import { loadLibrary, LIBRARY_DIR } from '../../src/lessons/library.mjs';
import { parseLessonSettings } from '../../src/lessons/settings.mjs';

const lessons = loadLibrary(LIBRARY_DIR);
const byId = (id) => lessons.find((l) => l.id === id);
/** @param {object} [over] */
const settingsOf = (over = {}) => parseLessonSettings(JSON.stringify({ version: 1, ...over }), 'test');
const ids = (event, settings = settingsOf({ stack: ['flutter', 'web'] })) =>
  triggeredLessons({ lessons, settings, event }).map((l) => l.id).sort();
const cmd = (command) => ids({ kind: 'command', command });

test('edit of a tsx file triggers frontend-regression under web stack', () => {
  assert.deepEqual(ids({ kind: 'edit', relPath: 'src/App.tsx' }, settingsOf({ stack: ['web'] })), ['frontend-regression']);
  assert.deepEqual(ids({ kind: 'edit', relPath: 'src/App.tsx' }, settingsOf({ stack: ['flutter'] })), []);
});

test('generated dart file is excluded', () => {
  assert.deepEqual(ids({ kind: 'edit', relPath: 'lib/a.g.dart' }), []);
  assert.deepEqual(ids({ kind: 'edit', relPath: 'lib/a.dart' }), ['frontend-regression']);
});

test('settings.paths override adds a project path', () => {
  const plain = settingsOf({ stack: ['web'] });
  const over = settingsOf({ stack: ['web'], paths: { 'frontend-regression': { web: ['templates/**/*.njk'] } } });
  const ev = { kind: 'edit', relPath: 'templates/home/page.njk' };
  assert.deepEqual(ids(ev, plain), []);
  assert.deepEqual(ids(ev, over), ['frontend-regression']);
  // lesson's own paths still apply
  assert.deepEqual(ids({ kind: 'edit', relPath: 'a/b.css' }, over), ['frontend-regression']);
});

test('git push triggers unverified-done and stale-main; git status does not', () => {
  assert.deepEqual(cmd('git push origin main'), ['stale-main', 'unverified-done']);
  assert.deepEqual(cmd('git status'), []);
});

test('compound commands are split', () => {
  assert.ok(cmd('cd /repo && git push').includes('unverified-done'));
  assert.ok(cmd('FOO=1 git -C /repo push origin x').includes('unverified-done'));
  assert.deepEqual(cmd('grep -rn deploy docs/'), []);
  assert.deepEqual(cmd('cat docs/deploy.md'), []);
});

test('splitCommand splits on && || ; | and newlines, strips assignments and git -C', () => {
  assert.deepEqual(splitCommand('a && b; c | d'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(splitCommand('a || b\n  c  \n\n'), ['a', 'b', 'c']);
  assert.deepEqual(splitCommand('A=1 B=x git -C "/my repo" push'), ['git push']);
  assert.deepEqual(splitCommand('cd /x && git -C /y status'), ['cd /x', 'git status']);
});

test('splitCommand strips a leading env command and its assignments', () => {
  assert.deepEqual(splitCommand('env FOO=1 git push'), ['git push']);
  assert.deepEqual(splitCommand('env git push'), ['git push']);
  assert.deepEqual(splitCommand('sudo env A=1 B="x y" git -C /r push'), ['git push']);
  assert.deepEqual(ids({ kind: 'command', command: 'cd x && env FOO=1 git push' }).sort(), ['stale-main', 'unverified-done']);
  assert.deepEqual(splitCommand('envsubst < a'), ['envsubst < a']);
});

test('sessionStart triggers stale-main only', () => {
  assert.deepEqual(ids({ kind: 'sessionStart' }), ['stale-main']);
});

test('path with CJK and spaces matches', () => {
  const root = path.join(path.sep, 'tmp', 'r');
  const rel = toRelPosix(root, path.join(root, 'public', '主動邀約 x', '頁.html'));
  assert.equal(rel, 'public/主動邀約 x/頁.html');
  assert.deepEqual(ids({ kind: 'edit', relPath: rel }, settingsOf({ stack: ['web'] })), ['frontend-regression']);
});

test('toRelPosix returns null outside repo', () => {
  const root = path.join(path.sep, 'tmp', 'r');
  assert.equal(toRelPosix(root, path.join(path.sep, 'tmp', 'other', 'a.html')), null);
  assert.equal(toRelPosix(root, path.join(path.sep, 'tmp', 'r2', 'a.html')), null);
  assert.equal(toRelPosix(root, root), null);
  assert.equal(toRelPosix(root, path.join(root, 'lib', 'a.dart')), 'lib/a.dart');
});

test('reminder lists enforce condition and unset defaults', () => {
  const lesson = byId('frontend-regression');
  const settings = settingsOf({ stack: ['web'], remedies: { 'frontend-regression': { 'screenshot-receipt': { mode: 'enforce', rule: 'WA-1' } } } });
  const text = reminderText({ lesson, settings, recentCount: 1 });
  const lines = text.split('\n');
  assert.equal(lines[0], '[trust-kit 經驗庫] 前端改壞（frontend-regression）');
  for (const s of lesson.symptoms) assert.ok(text.includes(s), s);
  assert.ok(text.includes('screenshot-receipt enforce（WA-1）'));
  assert.ok(text.includes('layout-matrix 未設定（建議 off）'));
  assert.ok(text.includes('style-token-ratchet 未設定（建議 warn）'));
  const deliver = text.slice(text.indexOf('交付前你要做到'));
  assert.ok(deliver.includes(lesson.remedies.find((r) => r.id === 'screenshot-receipt').condition));
  // reviewer / human remedies are listed even when unset; unset machine remedies are not
  assert.ok(deliver.includes(lesson.remedies.find((r) => r.id === 'design-reference').condition));
  assert.ok(deliver.includes(lesson.remedies.find((r) => r.id === 'snapshot-compare').condition));
  assert.ok(!deliver.includes(lesson.remedies.find((r) => r.id === 'layout-matrix').condition));
  // every remedy's condition is shown: unset machine remedies as a suggestion on their status line.
  const layout = lesson.remedies.find((r) => r.id === 'layout-matrix');
  assert.ok(lines.includes(`- layout-matrix 未設定（建議 off） — 建議條件：${layout.condition}`), text);
  for (const r of lesson.remedies) assert.ok(text.includes(r.condition), r.id);
  // a remedy configured off shows its condition as not enabled.
  const off = reminderText({ lesson, settings: settingsOf({ stack: ['web'], remedies: { 'frontend-regression': { 'layout-matrix': { mode: 'off' } } } }), recentCount: 0 });
  assert.ok(off.split('\n').includes(`- layout-matrix off — 條件（未啟用）：${layout.condition}`), off);
  assert.equal(lines.at(-1), '近 30 天此類糾正：1 次');
});

test('reminder appends a settings error line', () => {
  const text = reminderText({ lesson: byId('stale-main'), settings: settingsOf(), recentCount: 0, settingsError: 'bad JSON' });
  const lines = text.split('\n');
  assert.equal(lines.at(-2), '近 30 天此類糾正：0 次');
  assert.ok(lines.at(-1).includes('bad JSON'));
});

test('separators inside quotes do not split, so read-only commands trigger nothing', () => {
  assert.deepEqual(cmd('grep -E "deploy|upload" docs/'), []);
  assert.deepEqual(cmd('rg "a|publish" src'), []);
  assert.deepEqual(cmd('git commit -m "fix; deploy later"'), []);
  assert.deepEqual(cmd("grep 'x && deploy' a.txt"), []);
  assert.deepEqual(splitCommand('git commit -m "a; b" && git push'), ['git commit -m "a; b"', 'git push']);
  assert.deepEqual(splitCommand('echo "say \\"a;b\\"" ; ls'), ['echo "say \\"a;b\\""', 'ls']);
});

test('git -c, git --no-pager and sudo are normalised', () => {
  assert.deepEqual(splitCommand('git -c x=y push'), ['git push']);
  assert.deepEqual(splitCommand('git --no-pager -C /r push'), ['git push']);
  assert.deepEqual(splitCommand('sudo git push'), ['git push']);
  for (const c of ['git -c x=y push', 'git --no-pager push', 'sudo git push']) {
    assert.deepEqual(cmd(c), ['stale-main', 'unverified-done'], c);
  }
});
