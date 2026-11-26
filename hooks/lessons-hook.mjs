#!/usr/bin/env node
// Claude Code hook for the lessons library (spec §8.0–8.4): reminders on edits, Bash commands and session start,
// session tracking, and correction capture. Usage: node lessons-hook.mjs <SessionStart|PreToolUse|PostToolUse|UserPromptSubmit>
// with the hook JSON on stdin. Never blocks a tool: always exits 0; on any error prints one stderr line and no stdout.
import fs from 'node:fs';
import path from 'node:path';
import { resolveStore, readSession, writeSession, ensureGitignore, SESSION_DIR } from '../src/lessons/store.mjs';
import { loadLessonSettings, activeLessons } from '../src/lessons/settings.mjs';
import { loadLibrary, LIBRARY_DIR } from '../src/lessons/library.mjs';
import { toRelPosix, triggeredLessons, reminderText } from '../src/lessons/match.mjs';
import { detectCorrection, appendCorrection, readCorrections } from '../src/lessons/corrections.mjs';
import { lessonStatus, unclassifiedCount, unclassifiedHint } from '../src/lessons/status.mjs';

/**
 * @typedef {import('../src/lessons/schema.mjs').Lesson} Lesson
 * @typedef {import('../src/lessons/store.mjs').Store} Store
 * @typedef {import('../src/lessons/store.mjs').SessionState} SessionState
 * @typedef {import('../src/lessons/settings.mjs').LessonSettings} LessonSettings
 */

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_COMMANDS = 50;
const LABEL_CMD = 'node "${CLAUDE_PLUGIN_ROOT}/bin/trust-kit.mjs" corrections label';

/** Real path of `abs`, resolving its nearest existing ancestor (the file itself may not exist yet). @param {string} abs */
function realPathLoose(abs) {
  const tail = [];
  let cur = abs;
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail); } catch { /* walk up */ }
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
}

/** Repo-relative POSIX path of the tool's target file, or null (no path, or outside the repo). */
function targetRelPath(/** @type {Store} */ store, /** @type {any} */ input, /** @type {string} */ cwd) {
  const p = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof p !== 'string' || p === '') return null;
  return toRelPosix(store.repoRoot, realPathLoose(path.resolve(cwd, p)));
}

/** Settings, active lessons (library fallback when a project lesson file is broken) and the combined error, if any. */
function loadContext(/** @type {Store} */ store) {
  const settings = loadLessonSettings(store.repoRoot);
  const errors = settings.error ? [settings.error] : [];
  /** @type {Lesson[]} */
  let lessons;
  try {
    lessons = activeLessons({ repoRoot: store.repoRoot, settings });
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
    const disabled = new Set(settings.disabled);
    lessons = loadLibrary(LIBRARY_DIR).filter((l) => !disabled.has(l.id));
  }
  return { settings, lessons, error: errors.length > 0 ? errors.join('\n') : undefined };
}

/** Confirmed-correction status for every lesson (now). */
function statuses(/** @type {Store} */ store, /** @type {Lesson[]} */ lessons, /** @type {LessonSettings} */ settings) {
  const corrections = readCorrections(store).items;
  return { corrections, byId: new Map(lessonStatus({ lessons, settings, corrections, now: new Date() }).map((s) => [s.id, s])) };
}

/**
 * Reminders for `triggered` lessons not yet reminded for `kind`; marks them in state. The settings error goes on the
 * last reminder only. @returns {string[]}
 */
function remind(store, ctx, state, /** @type {Lesson[]} */ triggered, /** @type {string} */ kind) {
  const fresh = triggered.filter((l) => !state.reminded.includes(`${l.id}:${kind}`));
  if (fresh.length === 0) return [];
  const { byId } = statuses(store, ctx.lessons, ctx.settings);
  return fresh.map((lesson, i) => {
    state.reminded.push(`${lesson.id}:${kind}`);
    return reminderText({ lesson, settings: ctx.settings, recentCount: byId.get(lesson.id)?.confirmedInWindow ?? 0,
      settingsError: i === fresh.length - 1 ? ctx.error : undefined });
  });
}

/** Writes session state; on an adopted repo's first session write, makes sure .gitignore covers .trust/.session/. */
function save(/** @type {Store} */ store, /** @type {string} */ sessionId, /** @type {SessionState} */ state) {
  const first = !fs.existsSync(path.join(store.dir, SESSION_DIR, `${sessionId}.json`));
  writeSession(store, sessionId, state);
  if (first && store.adopted) ensureGitignore(store);
}

/** Handles one hook event; returns the text to inject ('' for none). */
function handle(/** @type {string} */ event, /** @type {any} */ input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('stdin is not a JSON object');
  const sessionId = input.session_id;
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('missing session_id');
  const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd();
  const store = resolveStore(cwd);
  if (!store) return '';
  const state = readSession(store, sessionId);

  if (event === 'PreToolUse' || event === 'PostToolUse') {
    const tool = input.tool_name;
    if (EDIT_TOOLS.has(tool)) {
      const relPath = targetRelPath(store, input, cwd);
      if (relPath === null) return '';
      if (event === 'PostToolUse') {
        if (!state.touched.includes(relPath)) state.touched.push(relPath);
        state.wrote = true;
        save(store, sessionId, state);
        return '';
      }
      const ctx = loadContext(store);
      const texts = remind(store, ctx, state, triggeredLessons({ lessons: ctx.lessons, settings: ctx.settings, event: { kind: 'edit', relPath } }), 'edit');
      if (texts.length > 0) save(store, sessionId, state);
      return texts.join('\n\n');
    }
    if (tool === 'Bash' && event === 'PreToolUse') {
      const command = input.tool_input?.command;
      if (typeof command !== 'string' || command.trim() === '') return '';
      const ctx = loadContext(store);
      const triggered = triggeredLessons({ lessons: ctx.lessons, settings: ctx.settings, event: { kind: 'command', command } });
      if (triggered.length === 0) return '';
      state.commands = [...state.commands.filter((c) => c !== command), command].slice(-MAX_COMMANDS);
      const texts = remind(store, ctx, state, triggered, 'command');
      save(store, sessionId, state);
      return texts.join('\n\n');
    }
    return '';
  }

  if (event === 'UserPromptSubmit') {
    const prompt = input.prompt;
    if (typeof prompt !== 'string' || prompt === '') return '';
    const ctx = loadContext(store);
    const found = detectCorrection({ prompt, lessons: ctx.lessons, settings: ctx.settings, state });
    /** @type {(string | null)[]} */
    const targets = found.unmatched ? [null] : found.lessons;
    if (targets.length === 0) return '';
    const lines = ['[trust-kit 經驗庫] 使用者這則訊息像是在糾正，已記錄為未確認（unconfirmed）：'];
    for (const lessonId of targets) {
      const lesson = ctx.lessons.find((l) => l.id === lessonId);
      const matching = lesson
        ? state.touched.filter((relPath) => triggeredLessons({ lessons: [lesson], settings: ctx.settings, event: { kind: 'edit', relPath } }).length > 0)
        : [];
      const files = matching.length > 0 ? matching : [...state.touched];
      const c = appendCorrection(store, { sessionId, lesson: lessonId, status: 'unconfirmed', files, symptom: null },
        { recordQuote: ctx.settings.recordQuote, prompt });
      lines.push(`- 剛記錄了 ${c.id}（${lessonId ? `猜測：${lesson?.title ?? lessonId}，${lessonId}` : '未歸類，lesson: null'}）`);
    }
    lines.push('請跟使用者確認這是不是糾正、屬於哪一類後執行（不是糾正就加 --dismiss；未知類別用 none）：',
      `${LABEL_CMD} <id> <lesson|none> [--symptom <文字>] [--dismiss]`);
    return lines.join('\n');
  }

  if (event === 'SessionStart') {
    const ctx = loadContext(store);
    const texts = remind(store, ctx, state, triggeredLessons({ lessons: ctx.lessons, settings: ctx.settings, event: { kind: 'sessionStart' } }), 'sessionStart');
    if (texts.length > 0) save(store, sessionId, state);
    const { corrections, byId } = statuses(store, ctx.lessons, ctx.settings);
    for (const lesson of ctx.lessons) {
      const s = byId.get(lesson.id);
      if (!s || s.suggestions.length === 0) continue;
      const what = s.suggestions.map((x) => `${x.remedy} 升 ${x.to}`).join('、');
      texts.push(`[trust-kit 經驗庫] ${lesson.title} ${lesson.escalation.windowDays} 天內第 ${s.confirmedInWindow} 次：建議 ${what}，詳見 \`trust-kit lessons status\``);
    }
    const n = unclassifiedCount(corrections);
    if (n >= 2) texts.push(`[trust-kit 經驗庫] ${unclassifiedHint(n)}`);
    return texts.join('\n\n');
  }
  return '';
}

try {
  const event = process.argv[2] ?? '';
  const text = handle(event, JSON.parse(fs.readFileSync(0, 'utf8')));
  if (text) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } })}\n`);
} catch (e) {
  process.stderr.write(`trust-kit lessons: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}\n`);
}
process.exitCode = 0;
