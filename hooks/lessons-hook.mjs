#!/usr/bin/env node
// Claude Code hook for the lessons library (spec §8.0–8.4): reminders on edits, Bash commands and session start,
// session tracking, and correction capture. Usage: node lessons-hook.mjs <SessionStart|PreToolUse|PostToolUse|UserPromptSubmit>
// with the hook JSON on stdin. Never blocks a tool: always exits 0; on any error prints one stderr line and no stdout.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {import('../src/lessons/schema.mjs').Lesson} Lesson
 * @typedef {import('../src/lessons/store.mjs').Store} Store
 * @typedef {import('../src/lessons/store.mjs').SessionState} SessionState
 * @typedef {import('../src/lessons/settings.mjs').LessonSettings} LessonSettings
 */

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_COMMANDS = 50;
const SETTINGS_ERROR_KEY = 'settings-error';
/** Absolute path of the trust-kit CLI: $CLAUDE_PLUGIN_ROOT (set for hooks, not for Claude's Bash tool) or this checkout. */
const CLI_PATH = process.env.CLAUDE_PLUGIN_ROOT
  ? path.join(process.env.CLAUDE_PLUGIN_ROOT, 'bin', 'trust-kit.mjs')
  : fileURLToPath(new URL('../bin/trust-kit.mjs', import.meta.url));
/** Runnable CLI prefix, e.g. `node "/abs/bin/trust-kit.mjs"`. */
const CLI = `node ${JSON.stringify(CLI_PATH)}`;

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
  return L.toRelPosix(store.repoRoot, realPathLoose(path.resolve(cwd, p)));
}

/** Settings, active lessons (library fallback when a project lesson file is broken) and the combined error, if any. */
function loadContext(/** @type {Store} */ store) {
  const settings = L.loadLessonSettings(store.repoRoot);
  const errors = settings.error ? [settings.error] : [];
  /** @type {Lesson[]} */
  let lessons;
  try {
    lessons = L.activeLessons({ repoRoot: store.repoRoot, settings });
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
    const disabled = new Set(settings.disabled);
    lessons = L.loadLibrary(L.LIBRARY_DIR).filter((l) => !disabled.has(l.id));
  }
  return { settings, lessons, error: errors.length > 0 ? errors.join('\n') : undefined };
}

/** Confirmed-correction status for every lesson (now). */
function statuses(/** @type {Store} */ store, /** @type {Lesson[]} */ lessons, /** @type {LessonSettings} */ settings) {
  const corrections = L.readCorrections(store).items;
  return { corrections, byId: new Map(L.lessonStatus({ lessons, settings, corrections, now: new Date() }).map((s) => [s.id, s])) };
}

/** Reminders for `triggered` lessons not yet reminded for `kind`; marks them in state. @returns {string[]} */
function remind(store, ctx, state, /** @type {Lesson[]} */ triggered, /** @type {string} */ kind) {
  const fresh = triggered.filter((l) => !state.reminded.includes(`${l.id}:${kind}`));
  if (fresh.length === 0) return [];
  const { byId } = statuses(store, ctx.lessons, ctx.settings);
  return fresh.map((lesson) => {
    state.reminded.push(`${lesson.id}:${kind}`);
    return L.reminderText({ lesson, settings: ctx.settings, recentCount: byId.get(lesson.id)?.confirmedInWindow ?? 0 });
  });
}

/** Writes session state; on an adopted repo's first session write, makes sure .gitignore covers .trust/.session/. */
function save(/** @type {Store} */ store, /** @type {string} */ sessionId, /** @type {SessionState} */ state) {
  const first = !fs.existsSync(path.join(store.dir, L.SESSION_DIR, `${sessionId}.json`));
  L.writeSession(store, sessionId, state);
  if (first && store.adopted) L.ensureGitignore(store);
}

/** Whether this event/tool pair can do anything (checked before any git or file access). */
function relevant(/** @type {string} */ event, /** @type {any} */ input) {
  if (event === 'SessionStart' || event === 'UserPromptSubmit') return true;
  if (event === 'PreToolUse') return EDIT_TOOLS.has(input.tool_name) || input.tool_name === 'Bash';
  if (event === 'PostToolUse') return EDIT_TOOLS.has(input.tool_name);
  return false;
}

/**
 * The event's own output parts and whether state changed. Returns null when the event does nothing in this repo
 * (no settings-error line either).
 * @returns {{ texts: string[], dirty: boolean } | null}
 */
function dispatch(event, input, store, ctx, state, sessionId, cwd) {
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    if (EDIT_TOOLS.has(input.tool_name)) {
      const relPath = targetRelPath(store, input, cwd);
      if (relPath === null) return null;
      if (event === 'PostToolUse') {
        if (!state.touched.includes(relPath)) state.touched.push(relPath);
        state.wrote = true;
        return { texts: [], dirty: true };
      }
      const texts = remind(store, ctx, state, L.triggeredLessons({ lessons: ctx.lessons, settings: ctx.settings, event: { kind: 'edit', relPath } }), 'edit');
      return { texts, dirty: texts.length > 0 };
    }
    const command = input.tool_input?.command;
    if (typeof command !== 'string' || command.trim() === '') return null;
    const triggered = L.triggeredLessons({ lessons: ctx.lessons, settings: ctx.settings, event: { kind: 'command', command } });
    if (triggered.length === 0) return { texts: [], dirty: false };
    state.commands = [...state.commands.filter((c) => c !== command), command].slice(-MAX_COMMANDS);
    return { texts: remind(store, ctx, state, triggered, 'command'), dirty: true };
  }

  if (event === 'UserPromptSubmit') {
    const prompt = input.prompt;
    if (typeof prompt !== 'string' || prompt === '') return null;
    const found = L.detectCorrection({ prompt, lessons: ctx.lessons, settings: ctx.settings, state });
    /** @type {(string | null)[]} */
    const targets = found.unmatched ? [null] : found.lessons;
    if (targets.length === 0) return { texts: [], dirty: false };
    // At most one unclassified (lesson: null) capture per session (spec §8.3).
    if (found.unmatched) state.reminded.push(L.UNCLASSIFIED_KEY);
    const lines = ['[trust-kit 經驗庫] 使用者這則訊息像是在糾正，已記錄為未確認（unconfirmed）：'];
    for (const lessonId of targets) {
      const lesson = ctx.lessons.find((l) => l.id === lessonId);
      const matching = lesson
        ? state.touched.filter((relPath) => L.triggeredLessons({ lessons: [lesson], settings: ctx.settings, event: { kind: 'edit', relPath } }).length > 0)
        : [];
      const files = matching.length > 0 ? matching : [...state.touched];
      const c = L.appendCorrection(store, { sessionId, lesson: lessonId, status: 'unconfirmed', files, symptom: null },
        { recordQuote: ctx.settings.recordQuote, prompt });
      lines.push(`- 剛記錄了 ${c.id}（${lessonId ? `猜測：${lesson?.title ?? lessonId}，${lessonId}` : '未歸類，lesson: null'}）`);
    }
    lines.push('請跟使用者確認這是不是糾正、屬於哪一類後執行（不是糾正就加 --dismiss；未知類別用 none）：',
      `${CLI} corrections label <id> <lesson|none> [--symptom <文字>] [--dismiss]`);
    return { texts: [lines.join('\n')], dirty: found.unmatched };
  }

  // SessionStart
  const texts = remind(store, ctx, state, L.triggeredLessons({ lessons: ctx.lessons, settings: ctx.settings, event: { kind: 'sessionStart' } }), 'sessionStart');
  const dirty = texts.length > 0;
  const { corrections, byId } = statuses(store, ctx.lessons, ctx.settings);
  for (const lesson of ctx.lessons) {
    const s = byId.get(lesson.id);
    if (!s || s.suggestions.length === 0) continue;
    const what = s.suggestions.map((x) => `${x.remedy} 升 ${x.to}`).join('、');
    texts.push(`[trust-kit 經驗庫] ${lesson.title} ${lesson.escalation.windowDays} 天內第 ${s.confirmedInWindow} 次：建議 ${what}，詳見 \`${CLI} lessons status\``);
  }
  const n = L.unclassifiedCount(corrections);
  if (n >= 2) texts.push(`[trust-kit 經驗庫] ${L.unclassifiedHint(n)}`);
  // Adopted after corrections were recorded in the user store: they stay there until `trust-kit init` moves them in.
  if (store.adopted && fs.existsSync(path.join(L.userStoreDir(store.repoRoot), L.CORRECTIONS_FILE))) {
    texts.push(`[trust-kit 經驗庫] 這個 repo 採用前記錄的糾正還在使用者目錄（${L.userStoreDir(store.repoRoot)}），執行 \`${CLI} init\` 移進 .trust/corrections.jsonl`);
  }
  texts.push(`trust-kit CLI：${CLI}（session：${sessionId}）`);
  return { texts, dirty };
}

/** Handles one hook event; returns the text to inject ('' for none). */
function handle(/** @type {string} */ event, /** @type {any} */ input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('stdin is not a JSON object');
  if (!relevant(event, input)) return '';
  const sessionId = input.session_id;
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('missing session_id');
  const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd();
  const store = L.resolveStore(cwd);
  if (!store) return '';
  const state = L.readSession(store, sessionId);
  const ctx = loadContext(store);
  const out = dispatch(event, input, store, ctx, state, sessionId, cwd);
  if (!out) return '';
  let { texts, dirty } = out;
  // A broken settings file is reported once per session, at the very end of whatever this event injects.
  if (ctx.error && !state.reminded.includes(SETTINGS_ERROR_KEY)) {
    state.reminded.push(SETTINGS_ERROR_KEY);
    texts = [...texts, `經驗庫設定檔有錯，已改用預設值：${ctx.error}`];
    dirty = true;
  }
  if (dirty) save(store, sessionId, state);
  return texts.join('\n\n');
}

/** @type {any} */
let L;
try {
  L = Object.assign({},
    await import('../src/lessons/store.mjs'),
    await import('../src/lessons/settings.mjs'),
    await import('../src/lessons/library.mjs'),
    await import('../src/lessons/match.mjs'),
    await import('../src/lessons/corrections.mjs'),
    await import('../src/lessons/status.mjs'));
  const event = process.argv[2] ?? '';
  const text = handle(event, JSON.parse(fs.readFileSync(0, 'utf8')));
  if (text) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } })}\n`);
} catch (e) {
  process.stderr.write(`trust-kit lessons: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}\n`);
}
process.exitCode = 0;
