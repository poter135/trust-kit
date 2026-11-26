// `trust-kit init`: adopt a repo for lessons (.trust/, .trust/lessons.json) and move user-level corrections in (spec §8.0).
import fs from 'node:fs';
import path from 'node:path';
import { CORRECTIONS_FILE } from './corrections.mjs';
import { loadLessonSettings, SETTINGS_FILE } from './settings.mjs';
import { ensureGitignore, userStoreDir } from './store.mjs';

/**
 * Adopts `repoRoot`: creates `.trust/` and `.trust/lessons.json` (`{ version: 1, stack: <detected>, recordQuote: false }`)
 * when missing — an existing settings file is never overwritten — makes sure .gitignore ignores `.trust/.session/`, and
 * appends the user-level corrections log (written before adoption) to `.trust/corrections.jsonl` verbatim, deleting the
 * source only after the append succeeded. Safe to run again.
 * @param {string} repoRoot absolute, realpath'd repo root (as resolveStore returns it)
 * @returns {{ created: string[], moved: number }} repo-relative paths created, and correction lines moved
 */
export function initProject(repoRoot) {
  /** @type {string[]} */
  const created = [];
  const dir = path.join(repoRoot, '.trust');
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
  return { created, moved: moveCorrections(path.join(userStoreDir(repoRoot), CORRECTIONS_FILE), path.join(dir, CORRECTIONS_FILE)) };
}

/** Appends the non-empty lines of `from` to `to` (starting a fresh line if needed), then deletes `from`. @returns {number} lines moved */
function moveCorrections(/** @type {string} */ from, /** @type {string} */ to) {
  if (!fs.existsSync(from)) return 0;
  const lines = fs.readFileSync(from, 'utf8').split('\n').filter((l) => l.trim() !== '');
  if (lines.length > 0) {
    let lead = '';
    if (fs.existsSync(to)) {
      const text = fs.readFileSync(to, 'utf8');
      if (text !== '' && !text.endsWith('\n')) lead = '\n';
    }
    fs.appendFileSync(to, `${lead}${lines.join('\n')}\n`);
  }
  fs.rmSync(from);
  return lines.length;
}
