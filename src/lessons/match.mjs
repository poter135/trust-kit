// Lesson trigger matching (edited paths, Bash commands, session start) and the reminder text injected by the hook.
import path from 'node:path';
import picomatch from '../../vendor/picomatch/index.js';
import { remedyState } from './settings.mjs';

/**
 * @typedef {import('./schema.mjs').Lesson} Lesson
 * @typedef {import('./settings.mjs').LessonSettings} LessonSettings
 * @typedef {{ kind: 'edit', relPath: string } | { kind: 'command', command: string } | { kind: 'sessionStart' }} TriggerEvent
 */

/**
 * Repo-relative POSIX path of `absPath`, or null when it is outside `repoRoot` (or is the root itself).
 * @param {string} repoRoot @param {string} absPath @returns {string | null}
 */
export function toRelPosix(repoRoot, absPath) {
  const rel = path.relative(path.resolve(repoRoot), path.resolve(repoRoot, absPath));
  if (rel === '' || path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return null;
  return rel.split(path.sep).join('/');
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/;
const GIT_C = /^git\s+-C\s+(?:"[^"]*"|'[^']*'|\S+)(?=\s|$)/;

/**
 * Splits a shell command into segments on `&&`, `||`, `;`, `|` and newlines. Each segment is trimmed, loses leading
 * `NAME=value` assignments, and has `git -C <path>` normalised to `git`. Empty segments are dropped. Quoting is not
 * parsed, so a separator inside quotes also splits (this can only add segments, never hide a command).
 * @param {string} command @returns {string[]}
 */
export function splitCommand(command) {
  return command.split(/&&|\|\||[;|\n]/).map((raw) => {
    let seg = raw.trim();
    while (ASSIGNMENT.test(seg)) seg = seg.replace(ASSIGNMENT, '');
    while (GIT_C.test(seg)) seg = seg.replace(GIT_C, 'git');
    return seg;
  }).filter((s) => s.length > 0);
}

/**
 * Path globs for a lesson under the project's stacks: the lesson's globs plus the project's `paths` override for
 * that lesson, unioned over stacks. Split into include and exclude (`!`-prefixed) globs.
 * @param {Lesson} lesson @param {LessonSettings} settings
 */
function pathGlobs(lesson, settings) {
  /** @type {string[]} */
  const include = [];
  /** @type {string[]} */
  const exclude = [];
  for (const stack of settings.stack) {
    const globs = [...(lesson.triggers.paths?.[stack] ?? []), ...(settings.paths[lesson.id]?.[stack] ?? [])];
    for (const g of globs) {
      if (g.startsWith('!')) exclude.push(g.slice(1));
      else include.push(g);
    }
  }
  return { include, exclude };
}

/**
 * Lessons triggered by one event, in input order. No per-session dedupe (the hook does that).
 * @param {{ lessons: Lesson[], settings: LessonSettings, event: TriggerEvent }} opts @returns {Lesson[]}
 */
export function triggeredLessons({ lessons, settings, event }) {
  if (event.kind === 'sessionStart') return lessons.filter((l) => l.triggers.sessionStart === true);
  if (event.kind === 'command') {
    const segments = splitCommand(event.command);
    return lessons.filter((l) => {
      const res = (l.triggers.commands ?? []).map((src) => new RegExp(src));
      return segments.some((seg) => res.some((re) => re.test(seg)));
    });
  }
  if (event.kind === 'edit') {
    return lessons.filter((l) => {
      const { include, exclude } = pathGlobs(l, settings);
      if (include.length === 0 || !picomatch(include, { dot: true })(event.relPath)) return false;
      return exclude.length === 0 || !picomatch(exclude, { dot: true })(event.relPath);
    });
  }
  return [];
}

/**
 * Reminder injected when a lesson triggers (spec §8.1): title, symptoms, each remedy's project state, what must be
 * done before delivery (warn/enforce conditions plus reviewer/human remedies), and the recent correction count.
 * @param {{ lesson: Lesson, settings: LessonSettings, recentCount: number, settingsError?: string }} opts
 * @returns {string}
 */
export function reminderText({ lesson, settings, recentCount, settingsError }) {
  const lines = [`[trust-kit 經驗庫] ${lesson.title}（${lesson.id}）`, '容易出的錯：'];
  for (const s of lesson.symptoms) lines.push(`- ${s}`);
  lines.push('這個專案目前：');
  /** @type {string[]} */
  const todo = [];
  for (const r of lesson.remedies) {
    const st = remedyState(settings, lesson.id, r.id);
    const mode = st.configured ? st.mode : `未設定（建議 ${r.defaultMode}）`;
    lines.push(`- ${r.id} ${mode}${st.rule ? `（${st.rule}）` : ''}`);
    if (st.mode === 'warn' || st.mode === 'enforce') todo.push(`- ${r.id}（${st.mode}）：${r.condition}`);
    else if (r.supervision === 'reviewer' || r.supervision === 'human') todo.push(`- ${r.id}（${r.supervision} 把關）：${r.condition}`);
  }
  lines.push('交付前你要做到：', ...(todo.length > 0 ? todo : ['- （本專案尚未啟用此條目的檢查）']));
  lines.push(`近 ${lesson.escalation.windowDays} 天此類糾正：${recentCount} 次`);
  if (settingsError) lines.push(`經驗庫設定檔有錯，已改用預設值：${settingsError}`);
  return lines.join('\n');
}
