// Where lesson hook/CLI data lives (adopted repo: <repoRoot>/.trust/; otherwise <TRUST_KIT_HOME ?? ~/.trust-kit>/repos/<sha16>/)
// and per-session state (<dir>/.session/<sessionId>.json). Synchronous: hooks call this on every tool use.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LessonError } from './schema.mjs';

/**
 * @typedef {{ repoRoot: string, adopted: boolean, dir: string }} Store
 * @typedef {{ reminded: string[], touched: string[], commands: string[], wrote: boolean }} SessionState
 *   `reminded` holds `<lessonId>:<edit|command|sessionStart>` keys (one reminder per lesson per trigger kind).
 */

export const SESSION_DIR = '.session';
export const GITIGNORE_LINE = '.trust/.session/';
const GITIGNORE_EQUIVALENTS = ['.trust/.session/', '.trust/.session', '/.trust/.session/', '/.trust/.session'];
const SESSION_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Finds the git repo containing `cwd` and where its lesson data goes. Never throws.
 * @param {string} cwd @returns {Store | null} null when `cwd` is not inside a git work tree
 */
export function resolveStore(cwd) {
  let repoRoot;
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    if (!top) return null;
    repoRoot = fs.realpathSync(top);
  } catch {
    return null;
  }
  const adopted = isAdopted(repoRoot);
  return { repoRoot, adopted, dir: adopted ? path.join(repoRoot, '.trust') : userStoreDir(repoRoot) };
}

const isDir = (/** @type {string} */ p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * Whether the repo has adopted trust-kit: trust.config.json exists or `.trust` is a directory (a plain file named
 * `.trust` is not adoption). The one adoption check for hooks and CLI. @param {string} repoRoot @returns {boolean}
 */
export function isAdopted(repoRoot) {
  return fs.existsSync(path.join(repoRoot, 'trust.config.json')) || isDir(path.join(repoRoot, '.trust'));
}

/**
 * Throws LessonError (labelled `label`) when `<repoRoot>/.trust` exists but is not a directory.
 * @param {string} repoRoot @param {string} label
 */
export function assertTrustDir(repoRoot, label) {
  const dir = path.join(repoRoot, '.trust');
  if (fs.existsSync(dir) && !isDir(dir)) {
    throw new LessonError('(repo)', `${dir} exists but is not a directory`, 'rename or remove that file, then run `trust-kit init`', label);
  }
}

/**
 * Throws LessonError (labelled `label`) unless the repo has adopted trust-kit and `.trust` (if present) is a directory,
 * so writers under .trust/ fail with a clear message instead of a file-system error.
 * @param {string} repoRoot @param {string} label
 */
export function requireAdopted(repoRoot, label) {
  assertTrustDir(repoRoot, label);
  if (!isAdopted(repoRoot)) {
    throw new LessonError('(repo)', `${repoRoot} has not adopted trust-kit (no trust.config.json and no .trust/ directory)`,
      'run `trust-kit init` first, then retry', label);
  }
}

/**
 * The user-level lesson data directory for a repo: <TRUST_KIT_HOME ?? ~/.trust-kit>/repos/<sha256(repoRoot) first 16 hex>.
 * Used by non-adopted repos; `trust-kit init` moves its corrections into the repo.
 * @param {string} repoRoot absolute, realpath'd repo root (as resolveStore returns it) @returns {string}
 */
export function userStoreDir(repoRoot) {
  const home = process.env.TRUST_KIT_HOME || path.join(os.homedir(), '.trust-kit');
  const sha16 = crypto.createHash('sha256').update(repoRoot).digest('hex').slice(0, 16);
  return path.join(home, 'repos', sha16);
}

/** @param {Store} store @param {string} sessionId */
function sessionFile(store, sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
    throw new Error(`invalid session id ${JSON.stringify(sessionId)}: only [A-Za-z0-9_-] allowed`);
  }
  return path.join(store.dir, SESSION_DIR, `${sessionId}.json`);
}

/** Whether hook state exists for `sessionId` (throws for an invalid id). @param {Store} store @param {string} sessionId */
export function hasSession(store, sessionId) {
  return fs.existsSync(sessionFile(store, sessionId));
}

/** @returns {SessionState} */
const emptyState = () => ({ reminded: [], touched: [], commands: [], wrote: false });
const strList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');

/**
 * Reads session state; a missing, unreadable or malformed file yields the empty state.
 * @param {Store} store @param {string} sessionId @returns {SessionState}
 */
export function readSession(store, sessionId) {
  const file = sessionFile(store, sessionId);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return emptyState();
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
  const { reminded, touched, commands, wrote } = raw;
  if (!strList(reminded) || !strList(touched) || !strList(commands) || typeof wrote !== 'boolean') return emptyState();
  return { reminded, touched, commands, wrote };
}

/**
 * Writes session state, creating directories (temp file + rename so readers never see half a file).
 * @param {Store} store @param {string} sessionId @param {SessionState} state
 */
export function writeSession(store, sessionId, state) {
  const file = sessionFile(store, sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { reminded, touched, commands, wrote } = state;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ reminded, touched, commands, wrote })}\n`);
  fs.renameSync(tmp, file);
}

/**
 * Adopted repos: makes sure <repoRoot>/.gitignore ignores `.trust/.session/` (appends once, keeps existing content).
 * Non-adopted repos are never touched.
 * @param {Store} store
 */
export function ensureGitignore(store) {
  if (!store.adopted) return;
  const file = path.join(store.repoRoot, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => GITIGNORE_EQUIVALENTS.includes(l.trim()))) return;
  const sep = text === '' || text.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(file, `${text}${sep}${GITIGNORE_LINE}\n`);
}
