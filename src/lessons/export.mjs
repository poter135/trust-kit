// `trust-kit lessons export <id>`: a project lesson as a file for trust-kit's lessons/ library (spec §8.6).
import fs from 'node:fs';
import path from 'node:path';
import { BANNED } from './banned.mjs';
import { LessonError, parseLesson } from './schema.mjs';
import { loadLessonSettings, localFiles, SETTINGS_FILE } from './settings.mjs';

const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-token, case-insensitive matcher: the term is bounded by start/end or a non-alphanumeric character. */
const tokenRe = (/** @type {string} */ t) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(t)}(?![A-Za-z0-9])`, 'i');

/**
 * Renders project lesson `id` (from the project's `local` lesson files, not the library) as a library file. Project
 * settings (path overrides, remedy modes and rules) are never part of the output. `problems` lists every output line
 * that contains a BANNED string (case-insensitive substring, checked everywhere, cannot be allowed), or the repo folder
 * name or an `extraBanned` term (case-insensitive whole token; not checked against the stack keys of `triggers.paths`;
 * a term listed in `allow` is skipped), plus a schema failure of the output. The caller must not write the file when
 * `problems` is non-empty. Throws LessonError when no project lesson has that id, or a project lesson file is invalid.
 * @param {{ repoRoot: string, id: string, extraBanned?: string[], allow?: string[] }} opts
 * @returns {{ json: string, problems: string[] }}
 */
export function exportLesson({ repoRoot, id, extraBanned = [], allow = [] }) {
  const settings = loadLessonSettings(repoRoot);
  const lesson = localFiles(repoRoot, settings.local)
    .map((rel) => parseLesson(fs.readFileSync(path.join(repoRoot, rel), 'utf8'), rel))
    .find((l) => l.id === id);
  if (!lesson) {
    throw new LessonError('id', `no project lesson "${id}" in ${settings.local.join(', ')}`,
      'pass the id of a project lesson (library lessons are already in trust-kit)', path.join(repoRoot, SETTINGS_FILE));
  }
  const json = `${JSON.stringify(lesson, null, 2)}\n`;
  const clean = (/** @type {string[]} */ list) => list.map((s) => s.trim()).filter(Boolean);
  const allowed = new Set(clean(allow).map((s) => s.toLowerCase()));
  /** @type {Map<string, string>} BANNED, deduplicated case-insensitively (first spelling wins) */
  const banned = new Map();
  for (const t of BANNED) if (!banned.has(t.toLowerCase())) banned.set(t.toLowerCase(), t);
  /** @type {Map<string, string>} lower-cased term → term as given (first spelling wins) */
  const project = new Map();
  for (const t of clean([path.basename(repoRoot), ...extraBanned])) {
    const low = t.toLowerCase();
    if (!banned.has(low) && !allowed.has(low) && !project.has(low)) project.set(low, t);
  }
  const projectRes = [...project.values()].map((t) => ({ t, re: tokenRe(t) }));
  // Stack keys of triggers.paths: JSON.stringify puts them at indent 6 as `"<stack>": [`.
  const stacks = new Set(Object.keys(lesson.triggers.paths ?? {}));
  const STACK_KEY = /^ {6}"([^"]*)": \[/;
  /** @type {string[]} */
  const problems = [];
  const flag = (/** @type {number} */ i, /** @type {string} */ t) =>
    problems.push(`line ${i + 1}: contains "${t}" (project name or path); make it generic`);
  json.split('\n').forEach((line, i) => {
    const lower = line.toLowerCase();
    for (const [low, t] of banned) if (lower.includes(low)) flag(i, t);
    const key = line.match(STACK_KEY);
    const text = key && stacks.has(key[1]) ? line.slice(key[0].length) : line;
    for (const { t, re } of projectRes) if (re.test(text)) flag(i, t);
  });
  try { parseLesson(json, `export of ${id}`); } catch (e) { problems.push(e instanceof Error ? e.message : String(e)); }
  return { json, problems };
}
