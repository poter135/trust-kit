// Lessons library loader: every <dir>/*.json is one lesson.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLesson, LessonError } from './schema.mjs';

/** trust-kit's bundled library: <trust-kit root>/lessons. */
export const LIBRARY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lessons');

/**
 * Loads all lessons in `dir`, sorted by id. A missing directory means no lessons.
 * @param {string} dir @returns {import('./schema.mjs').Lesson[]}
 */
export function loadLibrary(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  /** @type {Map<string, string>} */
  const seen = new Map();
  const lessons = files.map((name) => {
    const file = path.join(dir, name);
    const lesson = parseLesson(fs.readFileSync(file, 'utf8'), file);
    const prev = seen.get(lesson.id);
    if (prev) throw new LessonError('id', `duplicate lesson id "${lesson.id}" (also in ${prev})`, 'give each lesson a unique id', file);
    seen.set(lesson.id, file);
    return lesson;
  });
  return lessons.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
