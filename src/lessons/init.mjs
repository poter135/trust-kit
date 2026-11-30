// `trust-kit init`: adopt a repo for lessons (.trust/, .trust/lessons.json) and move user-level corrections in (spec §8.0).
import fs from 'node:fs';
import path from 'node:path';
import { CORRECTIONS_FILE } from './corrections.mjs';
import { LessonError } from './schema.mjs';
import { loadLessonSettings, SETTINGS_FILE } from './settings.mjs';
import { assertTrustDir, ensureGitignore, userStoreDir } from './store.mjs';

/**
 * Adopts `repoRoot`: creates `.trust/` and `.trust/lessons.json` (`{ version: 1, stack: <detected>, recordQuote: false }`)
 * when missing — an existing settings file is never overwritten — makes sure .gitignore ignores `.trust/.session/` and
 * .gitattributes has `.trust/corrections.jsonl merge=union` (so two branches appending to the log merge cleanly), and
 * appends the user-level corrections log (written before adoption) to `.trust/corrections.jsonl` verbatim, skipping lines
 * already there (same `id`, or identical text for lines without one), and deletes the source only after the append
 * succeeded. Safe to run again. Throws LessonError when `.trust` is a file or the move fails (the source is then kept).
 * @param {string} repoRoot absolute, realpath'd repo root (as resolveStore returns it)
 * @returns {{ created: string[], moved: number }} repo-relative paths created, and correction lines moved
 */
export function initProject(repoRoot) {
  /** @type {string[]} */
  const created = [];
  const dir = path.join(repoRoot, '.trust');
  assertTrustDir(repoRoot, dir);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir);
    created.push('.trust/');
  }
  const settingsFile = path.join(repoRoot, SETTINGS_FILE);
  if (!fs.existsSync(settingsFile)) {
    const { stack } = loadLessonSettings(repoRoot);
    fs.writeFileSync(settingsFile, `${JSON.stringify({ version: 1, stack, recordQuote: false }, null, 2)}\n`);
    created.push(SETTINGS_FILE);
  }
  ensureGitignore({ repoRoot, adopted: true, dir });
  ensureGitattributes(repoRoot);
  return { created, moved: moveCorrections(path.join(userStoreDir(repoRoot), CORRECTIONS_FILE), path.join(dir, CORRECTIONS_FILE)) };
}

export const GITATTRIBUTES_LINE = '.trust/corrections.jsonl merge=union';

/** Makes sure <repoRoot>/.gitattributes merges the append-only corrections log as a union (appends once). */
function ensureGitattributes(/** @type {string} */ repoRoot) {
  const file = path.join(repoRoot, '.gitattributes');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => l.trim().split(/\s+/).join(' ') === GITATTRIBUTES_LINE)) return;
  const sep = text === '' || text.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(file, `${text}${sep}${GITATTRIBUTES_LINE}\n`);
}

/** Identity of a log line: its `id` when it parses to an object with a string id, else its trimmed text. */
const lineKey = (/** @type {string} */ l) => {
  try { const o = JSON.parse(l); if (typeof o?.id === 'string') return `id:${o.id}`; } catch { /* not JSON */ }
  return `text:${l.trim()}`;
};

/**
 * Appends the non-empty lines of `from` that `to` does not already have (starting a fresh line if needed), then deletes
 * `from`. A failure leaves `from` in place. @returns {number} lines appended
 */
function moveCorrections(/** @type {string} */ from, /** @type {string} */ to) {
  if (!fs.existsSync(from)) return 0;
  try {
    const existing = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : '';
    const have = new Set(existing.split('\n').filter((l) => l.trim() !== '').map(lineKey));
    const lines = [];
    for (const l of fs.readFileSync(from, 'utf8').split('\n')) {
      if (l.trim() === '' || have.has(lineKey(l))) continue;
      have.add(lineKey(l));
      lines.push(l);
    }
    if (lines.length > 0) {
      const lead = existing !== '' && !existing.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(to, `${lead}${lines.join('\n')}\n`);
    }
    fs.rmSync(from);
    return lines.length;
  } catch (e) {
    throw new LessonError('corrections', `could not move ${from} into ${to} (${e instanceof Error ? e.message : String(e)})`,
      `make ${to} writable and run trust-kit init again; ${from} was kept`, to);
  }
}
