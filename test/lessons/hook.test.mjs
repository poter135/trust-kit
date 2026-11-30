import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, commit, git, writeFiles } from '../redgreen/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const hook = path.join(root, 'hooks', 'lessons-hook.mjs');
const CLI_RE = /node "([^"]+)"/;
/** The CLI path printed in `text` must be absolute and exist. */
function cliPath(text) {
  const m = text.match(CLI_RE);
  assert.ok(m, text);
  assert.ok(path.isAbsolute(m[1]), m[1]);
  assert.ok(fs.existsSync(m[1]), m[1]);
  return m[1];
}

/** Runs the hook for `event` with `input` (object → JSON, string → as is). */
function run(event, input, home) {
  const env = { ...process.env, TRUST_KIT_HOME: home };
  delete env.CLAUDE_PLUGIN_ROOT;
  const r = spawnSync(process.execPath, [hook, event], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** additionalContext of a hook run that must inject. */
function context(r, event) {
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, event);
  return out.hookSpecificOutput.additionalContext;
}
const silent = (r) => { assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, ''); };

/** Adopted web repo + temp home; cleans both up. */
function withRepo(fn, files = { 'trust.config.json': '{}\n', 'package.json': '{}\n', '.gitignore': 'node_modules/\n' }) {
  const repo = makeRepo();
  commit(repo, files);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-hook-home-')));
  try { return fn(repo, home); } finally { for (const d of [repo, home]) fs.rmSync(d, { recursive: true, force: true }); }
}
const edit = (repo, file, session = 's1', tool = 'Edit') =>
  ({ session_id: session, cwd: repo, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: file } });
const bash = (repo, command, session = 's1') =>
  ({ session_id: session, cwd: repo, tool_name: 'Bash', tool_input: { command } });
const corrections = (dir) => {
  const f = path.join(dir, 'corrections.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const confirmed = (lesson, daysAgo = 1) => JSON.stringify({ v: 1, id: `c-20261101-${crypto.randomBytes(2).toString('hex')}`,
  at: new Date(Date.now() - daysAgo * 86400000).toISOString(), sessionId: 'old', lesson, status: 'confirmed', files: [], symptom: null });

test('first edit of a frontend file injects the reminder once', () => withRepo((repo, home) => {
  const text = context(run('PreToolUse', edit(repo, path.join(repo, 'public', 'a.css')), home), 'PreToolUse');
  assert.match(text, /\[trust-kit 經驗庫\] .*（frontend-regression）/);
  assert.match(text, /近 30 天此類糾正：0 次/);
  // relative path resolved against cwd; same lesson, same kind → no second reminder.
  silent(run('PreToolUse', edit(repo, 'src/App.tsx', 's1', 'Write'), home));
  // a new session is reminded again.
  assert.match(context(run('PreToolUse', edit(repo, 'src/App.tsx', 's2'), home), 'PreToolUse'), /frontend-regression/);
  const state = JSON.parse(fs.readFileSync(path.join(repo, '.trust', '.session', 's1.json'), 'utf8'));
  assert.deepEqual(state.reminded, ['frontend-regression:edit']);
  assert.match(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /^\.trust\/\.session\/$/m);
}));

test('edit outside the repo does nothing', () => withRepo((repo, home) => {
  const other = makeRepo();
  try {
    silent(run('PreToolUse', edit(repo, path.join(other, 'public', 'a.css')), home));
    silent(run('PreToolUse', edit(repo, path.join(os.tmpdir(), 'loose.css')), home));
    silent(run('PostToolUse', edit(repo, path.join(other, 'public', 'a.css')), home));
    assert.equal(fs.existsSync(path.join(repo, '.trust')), false);
    assert.equal(git(repo, 'status', '--porcelain'), '');
    assert.equal(git(other, 'status', '--porcelain'), '');
    assert.deepEqual(fs.readdirSync(home), []);
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
}));

test('malformed stdin exits 0 with no stdout', () => withRepo((repo, home) => {
  for (const event of ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart']) {
    const r = run(event, '{not json', home);
    silent(r);
    assert.match(r.stderr, /^trust-kit lessons: /);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  silent(run('PreToolUse', '', home));
  silent(run('PreToolUse', 'null', home));
  silent(run('PreToolUse', { session_id: 's1', cwd: repo, tool_name: 'Edit' }, home)); // no tool_input
  silent(run('Bogus', edit(repo, 'public/a.css'), home));
}));

test('missing session_id exits 0 with no stdout', () => withRepo((repo, home) => {
  const input = edit(repo, 'public/a.css');
  delete input.session_id;
  silent(run('PreToolUse', input, home));
  silent(run('PreToolUse', { ...input, session_id: '../escape' }, home));
  silent(run('UserPromptSubmit', { cwd: repo, prompt: '跑版了' }, home));
  assert.equal(fs.existsSync(path.join(repo, '.trust')), false);
}));

test('broken lessons.json still reminds and appends the settings error line', () => withRepo((repo, home) => {
  writeFiles(repo, { '.trust/lessons.json': '{ "version": 1, ' });
  const text = context(run('PreToolUse', edit(repo, 'public/a.css'), home), 'PreToolUse');
  assert.match(text, /frontend-regression/);
  assert.match(text.trim().split('\n').at(-1), /^經驗庫設定檔有錯，已改用預設值：.*lessons\.json/);
  assert.equal(text.match(/經驗庫設定檔有錯/g).length, 1);
  // once per session: the next reminder in this session has no error line.
  assert.doesNotMatch(context(run('PreToolUse', bash(repo, 'git push'), home), 'PreToolUse'), /經驗庫設定檔有錯/);
  // an event with nothing else to say still reports it once in a new session, then stays quiet.
  const only = context(run('PreToolUse', edit(repo, 'src/util.mjs', 's2'), home), 'PreToolUse');
  assert.match(only, /^經驗庫設定檔有錯，已改用預設值：/);
  silent(run('PreToolUse', edit(repo, 'src/util.mjs', 's2'), home));
}));

test('correction after a frontend edit appends unconfirmed and asks to confirm', () => withRepo((repo, home) => {
  silent(run('PostToolUse', edit(repo, 'public/a.css'), home));
  const text = context(run('UserPromptSubmit', { session_id: 's1', cwd: repo, prompt: '這頁又跑版了' }, home), 'UserPromptSubmit');
  const rows = corrections(path.join(repo, '.trust'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'unconfirmed');
  assert.equal(rows[0].lesson, 'frontend-regression');
  assert.deepEqual(rows[0].files, ['public/a.css']);
  assert.equal('quote' in rows[0], false);
  assert.ok(text.includes(rows[0].id), text);
  assert.ok(text.includes('frontend-regression'), text);
  assert.ok(text.includes('corrections label <id> <lesson|none> [--symptom <文字>] [--dismiss]'), text);
  assert.equal(cliPath(text), path.join(root, 'bin', 'trust-kit.mjs'));
  // a correction word with no matching lesson, in a session with activity, is recorded with lesson null.
  const t2 = context(run('UserPromptSubmit', { session_id: 's1', cwd: repo, prompt: 'you did not test, not verified' }, home), 'UserPromptSubmit');
  const row = corrections(path.join(repo, '.trust'))[1];
  assert.equal(row.lesson, null);
  assert.ok(t2.includes(row.id), t2);
  // no correction word → nothing.
  silent(run('UserPromptSubmit', { session_id: 's1', cwd: repo, prompt: 'thanks, looks good' }, home));
  assert.equal(corrections(path.join(repo, '.trust')).length, 2);
}));

test('unclassified capture: only with session activity, once per session, never for prompts over 2000 characters', () => withRepo((repo, home) => {
  const prompt = (session, text) => run('UserPromptSubmit', { session_id: session, cwd: repo, prompt: text }, home);
  // no activity in the session → ordinary questions are not corrections.
  silent(prompt('s1', '我看不到 build 的 log，是不是 stack overflow 了'));
  silent(prompt('s1', '這個套件是不是過時了'));
  silent(prompt('s1', '這頁又跑版了'));
  assert.deepEqual(corrections(path.join(repo, '.trust')), []);
  // activity (an edit no lesson matches) → the first unmatched correction is recorded, the second is not.
  silent(run('PostToolUse', edit(repo, 'README.md'), home));
  assert.match(context(prompt('s1', '這頁又跑版了'), 'UserPromptSubmit'), /未歸類，lesson: null/);
  silent(prompt('s1', 'you did not test, not verified'));
  assert.equal(corrections(path.join(repo, '.trust')).length, 1);
  // a matching lesson is still recorded in a session that already has its unclassified row.
  silent(run('PostToolUse', edit(repo, 'public/a.css'), home));
  assert.match(context(prompt('s1', '跑版了'), 'UserPromptSubmit'), /frontend-regression/);
  assert.equal(corrections(path.join(repo, '.trust')).length, 2);
  // > 2000 characters → nothing, even for a matching lesson.
  silent(prompt('s1', `跑版了\n${'x'.repeat(2000)}`));
  assert.equal(corrections(path.join(repo, '.trust')).length, 2);
}));

test('non-adopted repo: nothing written inside the repo', () => withRepo((repo, home) => {
  const input = edit(repo, 'public/a.css');
  assert.match(context(run('PreToolUse', input, home), 'PreToolUse'), /frontend-regression/);
  silent(run('PostToolUse', input, home));
  context(run('UserPromptSubmit', { session_id: 's1', cwd: repo, prompt: '跑版了' }, home), 'UserPromptSubmit');
  run('SessionStart', { session_id: 's1', cwd: repo, source: 'startup' }, home);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(repo, '.trust')), false);
  const sha16 = crypto.createHash('sha256').update(repo).digest('hex').slice(0, 16);
  const dir = path.join(home, 'repos', sha16);
  assert.ok(fs.existsSync(path.join(dir, '.session', 's1.json')));
  assert.equal(corrections(dir).length, 1);
}, { 'package.json': '{}\n' }));

test('a plain file named .trust is not adoption', () => withRepo((repo, home) => {
  context(run('PreToolUse', edit(repo, 'public/a.css'), home), 'PreToolUse');
  assert.equal(git(repo, 'status', '--porcelain'), '');
}, { '.trust': 'not a dir\n', 'package.json': '{}\n' }));

test('git push via Bash triggers unverified-done reminder', () => withRepo((repo, home) => {
  const text = context(run('PreToolUse', bash(repo, 'cd sub && git push origin main'), home), 'PreToolUse');
  assert.match(text, /（unverified-done）/);
  assert.match(text, /（stale-main）/); // also a commands lesson; first command reminder for it
  silent(run('PreToolUse', bash(repo, 'git push'), home));
  silent(run('PreToolUse', bash(repo, 'ls -la'), home));
  const state = JSON.parse(fs.readFileSync(path.join(repo, '.trust', '.session', 's1.json'), 'utf8'));
  assert.deepEqual(state.commands, ['cd sub && git push origin main', 'git push']);
  assert.deepEqual([...state.reminded].sort(), ['stale-main:command', 'unverified-done:command']);
  // stale-main's sessionStart reminder does not consume its command reminder (and vice versa).
  const s = context(run('SessionStart', { session_id: 's3', cwd: repo, source: 'startup' }, home), 'SessionStart');
  assert.match(s, /（stale-main）/);
  assert.match(context(run('PreToolUse', bash(repo, 'git push', 's3'), home), 'PreToolUse'), /（stale-main）/);
}));

test('Bash commands list is deduped and capped at 50', () => withRepo((repo, home) => {
  for (let i = 0; i < 55; i++) run('PreToolUse', bash(repo, `git push origin b${i}`), home);
  run('PreToolUse', bash(repo, 'git push origin b54'), home);
  const { commands } = JSON.parse(fs.readFileSync(path.join(repo, '.trust', '.session', 's1.json'), 'utf8'));
  assert.equal(commands.length, 50);
  assert.equal(commands.at(-1), 'git push origin b54');
  assert.equal(new Set(commands).size, 50);
}));

test('SessionStart with two confirmed corrections mentions the suggestion', () => withRepo((repo, home) => {
  writeFiles(repo, { '.trust/corrections.jsonl': `${confirmed('frontend-regression')}\n${confirmed('frontend-regression', 3)}\n` });
  const text = context(run('SessionStart', { session_id: 's1', cwd: repo, source: 'startup' }, home), 'SessionStart');
  assert.match(text, /30 天內第 2 次：建議 screenshot-receipt 升 enforce/);
  assert.match(text, /詳見 `node "[^"]+" lessons status`/);
  cliPath(text);
  assert.doesNotMatch(text, /未歸類/);
  // ≥ 2 unclassified confirmed corrections → the fallback hint line.
  fs.appendFileSync(path.join(repo, '.trust', 'corrections.jsonl'), `${confirmed(null)}\n${confirmed(null)}\n`);
  assert.match(context(run('SessionStart', { session_id: 's2', cwd: repo, source: 'startup' }, home), 'SessionStart'),
    /有 2 筆未歸類糾正/);
}));

test('hooks.json commands point to existing files', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8'));
  const events = ['SessionStart', 'PreToolUse', 'PostToolUse', 'UserPromptSubmit'];
  assert.deepEqual(Object.keys(cfg.hooks).sort(), [...events].sort());
  for (const event of events) {
    const groups = cfg.hooks[event];
    assert.equal(groups.length, 1);
    const [h] = groups[0].hooks;
    assert.equal(h.type, 'command');
    assert.equal(h.command, `node "\${CLAUDE_PLUGIN_ROOT}/hooks/lessons-hook.mjs" ${event}`);
    const file = h.command.match(/"([^"]+)"/)[1].replace('${CLAUDE_PLUGIN_ROOT}', root);
    assert.ok(fs.existsSync(file), file);
  }
  assert.equal(cfg.hooks.PreToolUse[0].matcher, 'Edit|Write|MultiEdit|NotebookEdit|Bash');
  // PostToolUse only records edits; Bash would spawn node for nothing.
  assert.equal(cfg.hooks.PostToolUse[0].matcher, 'Edit|Write|MultiEdit|NotebookEdit');
  assert.equal(cfg.hooks.SessionStart[0].matcher, 'startup|resume|clear|compact');
});

test('SessionStart always names the CLI path, even with nothing else to inject', () => withRepo((repo, home) => {
  writeFiles(repo, { '.trust/lessons.json': JSON.stringify({ version: 1, disabled: ['stale-main'] }) });
  const text = context(run('SessionStart', { session_id: 's1', cwd: repo, source: 'startup' }, home), 'SessionStart');
  assert.equal(text, `trust-kit CLI：node ${JSON.stringify(path.join(root, 'bin', 'trust-kit.mjs'))}（session：s1）`);
  cliPath(text);
  // resume / compact: reminders already given, the CLI line with the session id is still there.
  for (const source of ['resume', 'compact']) {
    assert.equal(context(run('SessionStart', { session_id: 's1', cwd: repo, source }, home), 'SessionStart'), text);
  }
  // non-adopted repo: same line, its own session id.
  const other = makeRepo();
  try {
    commit(other, { 'README.md': 'x\n' });
    assert.match(context(run('SessionStart', { session_id: 'abc-9', cwd: other, source: 'startup' }, home), 'SessionStart'),
      /^trust-kit CLI：node "[^"]+"（session：abc-9）$/m);
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
}));

test('SessionStart in an adopted repo with corrections still in the user store suggests trust-kit init', () => withRepo((repo, home) => {
  const userDir = path.join(home, 'repos', crypto.createHash('sha256').update(repo).digest('hex').slice(0, 16));
  writeFiles(userDir, { 'corrections.jsonl': `${confirmed(null)}\n` });
  const text = context(run('SessionStart', { session_id: 's1', cwd: repo, source: 'startup' }, home), 'SessionStart');
  const hint = text.split('\n').filter((l) => l.includes('lessons init') || l.includes(' init`'));
  assert.equal(hint.length, 1, text);
  assert.match(hint[0], /^\[trust-kit 經驗庫\] .*糾正.*`node "[^"]+" init` 移進 \.trust\/corrections\.jsonl$/);
  // gone once moved.
  fs.rmSync(path.join(userDir, 'corrections.jsonl'));
  assert.doesNotMatch(context(run('SessionStart', { session_id: 's2', cwd: repo, source: 'startup' }, home), 'SessionStart'), / init`/);
}));

test('PostToolUse Bash is a no-op, even outside git', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-nogit-')));
  try {
    silent(run('PostToolUse', { session_id: 's1', cwd: dir, tool_name: 'Bash', tool_input: { command: 'git push' } }, dir));
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
