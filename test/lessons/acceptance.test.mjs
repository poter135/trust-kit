// End-to-end acceptance (spec §9): the real hook script and CLI as child processes, temp repos, TRUST_KIT_HOME set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, commit, git, writeFiles } from '../redgreen/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const hookScript = path.join(root, 'hooks', 'lessons-hook.mjs');
const bin = path.join(root, 'bin', 'trust-kit.mjs');
const FR = 'frontend-regression';

/** Repo + temp home, cleaned up afterwards. */
function withRepo(files, fn) {
  const repo = makeRepo();
  commit(repo, files);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-accept-home-')));
  const env = { ...process.env, TRUST_KIT_HOME: home };
  delete env.CLAUDE_PLUGIN_ROOT;
  try { return fn(repo, env); } finally { for (const d of [repo, home]) fs.rmSync(d, { recursive: true, force: true }); }
}
/** Runs the hook; returns the injected text ('' when silent). */
function hook(env, event, input) {
  const r = spawnSync(process.execPath, [hookScript, event], { input: JSON.stringify(input), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}
/** Runs the CLI in `cwd`. */
function cli(env, cwd, ...args) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const edit = (repo, session, file) => ({ session_id: session, cwd: repo, tool_name: 'Edit', tool_input: { file_path: file } });
/** The id the hook reported for the correction it just recorded. */
const recordedId = (text) => { const m = text.match(/剛記錄了 (c-\S+)（/); assert.ok(m, text); return m[1]; };
const rulesJson = JSON.stringify({ version: 1, rules: [{ id: 'R1', source: 'docs/rules.md#screenshot', summary: '截圖收據', layer: 'machine',
  status: 'enforced', check: { runnerId: 'unit', file: 'test/receipt.test.mjs', testName: 'receipt' } }] });

test('acceptance: spec §9 scenarios 1–3', () => withRepo({ 'package.json': '{}\n' }, (repo, env) => {
  // 1. new project, nothing configured: first edit of src/App.tsx reminds with 4 symptoms, 5 remedies, all 未設定.
  const lesson = JSON.parse(fs.readFileSync(path.join(root, 'lessons', `${FR}.json`), 'utf8'));
  const first = hook(env, 'PreToolUse', edit(repo, 's1', 'src/App.tsx'));
  assert.match(first, /（frontend-regression）/);
  assert.equal(lesson.symptoms.length, 4);
  for (const s of lesson.symptoms) assert.ok(first.includes(s), s);
  assert.equal(lesson.remedies.length, 5);
  for (const r of lesson.remedies) {
    assert.ok(first.includes(`- ${r.id} 未設定（建議 ${r.defaultMode}）`), r.id);
    assert.ok(first.includes(r.condition), `condition of ${r.id} shown in a fresh project's first reminder`);
  }
  // same session, another frontend file → no second reminder.
  assert.equal(hook(env, 'PreToolUse', edit(repo, 's1', path.join(repo, 'src', 'Other.css'))), '');
  hook(env, 'PostToolUse', edit(repo, 's1', 'src/App.tsx'));

  // 2. first correction: recorded unconfirmed (outside the repo, since it is not adopted), then labelled.
  const id1 = recordedId(hook(env, 'UserPromptSubmit', { session_id: 's1', cwd: repo, prompt: '這頁跑版了' }));
  assert.equal(git(repo, 'status', '--porcelain'), '', 'nothing written inside a non-adopted repo');
  let r = cli(env, repo, 'corrections', 'label', id1, FR, '--symptom', '溢出');
  assert.equal(r.status, 0, r.stderr);

  // 3. second correction within 30 days (another session), labelled too.
  hook(env, 'PostToolUse', edit(repo, 's2', 'src/App.tsx'));
  const id2 = recordedId(hook(env, 'UserPromptSubmit', { session_id: 's2', cwd: repo, prompt: '又跑版了' }));
  r = cli(env, repo, 'corrections', 'label', id2, FR, '--symptom', '溢出');
  assert.equal(r.status, 0, r.stderr);

  // the next session starts with the escalation suggestion.
  const start = hook(env, 'SessionStart', { session_id: 's3', cwd: repo, source: 'startup' });
  assert.match(start, /前端改壞 30 天內第 2 次：建議 .*screenshot-receipt 升 enforce/);
  assert.match(start, /layout-matrix 升 warn/);

  // the user agrees: adopt, register the implemented check, set the remedy; verify passes.
  r = cli(env, repo, 'init');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /moved 4 correction line/);
  writeFiles(repo, { '.trust/rules.json': rulesJson });
  r = cli(env, repo, 'lessons', 'set', FR, 'screenshot-receipt', '--mode', 'enforce', '--rule', 'R1');
  assert.equal(r.status, 0, r.stderr);
  r = cli(env, repo, 'lessons', 'verify');
  assert.equal(r.status, 0, r.stderr);
  // the reminder now shows the new state.
  assert.match(hook(env, 'PreToolUse', edit(repo, 's4', 'src/App.tsx')), /- screenshot-receipt enforce（R1）/);
}));

test('acceptance: spec §9 scenario 4', () => withRepo({ 'trust.config.json': '{}\n', 'package.json': '{}\n' }, (repo, env) => {
  // "不是" without any frontend edit in the session → no frontend-regression correction.
  hook(env, 'PostToolUse', edit(repo, 's1', 'README.md'));
  hook(env, 'UserPromptSubmit', { session_id: 's1', cwd: repo, prompt: '不是，這頁跑版了' });
  const file = path.join(repo, '.trust', 'corrections.jsonl');
  const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  assert.equal(rows.filter((c) => c.lesson === FR).length, 0);
  // positive control (§8.3): the correction word was seen, so it is recorded as unclassified.
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lesson, null);
  assert.equal(rows[0].status, 'unconfirmed');
}));

test('acceptance: spec §9 scenario 5', () => withRepo({ 'trust.config.json': '{}\n', 'package.json': '{}\n' }, (repo, env) => {
  writeFiles(repo, { '.trust/lessons.json': JSON.stringify({ version: 1,
    remedies: { [FR]: { 'screenshot-receipt': { mode: 'enforce', rule: 'R9' } } } }) });
  const r = cli(env, repo, 'lessons', 'verify');
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout + r.stderr, /R9/);
}));
