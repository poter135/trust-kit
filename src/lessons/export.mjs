// `trust-kit lessons export <id>`: a project lesson as a file for trust-kit's lessons/ library (spec §8.6).
import fs from 'node:fs';
import path from 'node:path';
import { BANNED } from './banned.mjs';
import { LessonError, parseLesson } from './schema.mjs';
import { loadLessonSettings, localFiles, SETTINGS_FILE } from './settings.mjs';

/**
 * Renders project lesson `id` (from the project's `local` lesson files, not the library) as a library file. Project
 * settings (path overrides, remedy modes and rules) are never part of the output. `problems` lists every line that
 * contains a BANNED string, the repo folder name or an `extraBanned` string (case-insensitive), plus a schema failure
 * of the output; the caller must not write the file when it is non-empty. Throws LessonError when no project lesson
 * has that id, or a project lesson file is invalid.
 * @param {{ repoRoot: string, id: string, extraBanned?: string[] }} opts
 * @returns {{ json: string, problems: string[] }}
 */
export function exportLesson({ repoRoot, id, extraBanned = [] }) {
  const settings = loadLessonSettings(repoRoot);
  const lesson = localFiles(repoRoot, settings.local)
    .map((rel) => parseLesson(fs.readFileSync(path.join(repoRoot, rel), 'utf8'), rel))
    .find((l) => l.id === id);
  if (!lesson) {
    throw new LessonError('id', `no project lesson "${id}" in ${settings.local.join(', ')}`,
      'pass the id of a project lesson (library lessons are already in trust-kit)', path.join(repoRoot, SETTINGS_FILE));
  }
  const json = `${JSON.stringify(lesson, null, 2)}\n`;
  /** @type {Map<string, string>} lower-cased term → term as given (first spelling wins) */
  const terms = new Map();
  for (const t of [...BANNED, path.basename(repoRoot), ...extraBanned].map((s) => s.trim()).filter(Boolean)) {
    if (!terms.has(t.toLowerCase())) terms.set(t.toLowerCase(), t);
  }
  /** @type {string[]} */
  const problems = [];
  json.split('\n').forEach((line, i) => {
    const lower = line.toLowerCase();
    for (const [low, t] of terms) {
      if (lower.includes(low)) problems.push(`line ${i + 1}: contains "${t}" (project name or path); make it generic`);
    }
  });
  try { parseLesson(json, `export of ${id}`); } catch (e) { problems.push(e instanceof Error ? e.message : String(e)); }
  return { json, problems };
}
