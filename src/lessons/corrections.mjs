// Corrections log (<store.dir>/corrections.jsonl): detection, append-only writes, labels and folding reads (spec §8.3).
// Append-only so several sessions and accounts can share the file: a label is a new `{"ref":…}` line, never a rewrite.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sessionLessons } from './match.mjs';

/**
 * @typedef {import('./schema.mjs').Lesson} Lesson
 * @typedef {import('./settings.mjs').LessonSettings} LessonSettings
 * @typedef {import('./store.mjs').Store} Store
 * @typedef {import('./store.mjs').SessionState} SessionState
 * @typedef {'unconfirmed' | 'confirmed' | 'dismissed'} CorrectionStatus
 * @typedef {{ v: 1, id: string, at: string, sessionId: string, lesson: string | null, status: CorrectionStatus,
 *   files: string[], symptom: string | null, quote?: string }} Correction
 * @typedef {Pick<Correction, 'sessionId' | 'lesson' | 'status' | 'files' | 'symptom'>} CorrectionInput
 */

export const CORRECTIONS_FILE = 'corrections.jsonl';
export const STATUSES = /** @type {const} */ (['unconfirmed', 'confirmed', 'dismissed']);
const QUOTE_MAX = 40;
/** Session-state `reminded` key marking that this session already recorded its one unclassified correction. */
export const UNCLASSIFIED_KEY = 'unclassified';
/** Longer prompts (characters) are not checked for corrections. */
export const PROMPT_MAX = 2000;
const SYMPTOM_MAX = 200;
const ID_RE = /^c-\d{8}-[0-9a-f]{4}$/;

export class CorrectionError extends Error {
  /** @param {string} msg */
  constructor(msg) { super(msg); this.name = 'CorrectionError'; }
}

/** @param {Store} store */
const fileOf = (store) => path.join(store.dir, CORRECTIONS_FILE);

/**
 * Lessons the user's prompt corrects: a lesson qualifies when one of its correctionWords appears in the prompt
 * (case-insensitive) and it triggered this session — a touched path matches it (`paths`), a recorded command matches
 * it (`commands`), or the session wrote anything (`sessionStart`). `unmatched` is true when some lesson's word
 * appeared, no lesson qualified, the session has activity (wrote, touched a file or ran a recorded command) and has
 * not yet recorded an unclassified correction (`reminded` lacks UNCLASSIFIED_KEY); the caller records it with
 * `lesson: null` and adds the key. Prompts longer than PROMPT_MAX characters (usually pasted content) are never
 * corrections.
 * @param {{ prompt: string, lessons: Lesson[], settings: LessonSettings, state: SessionState }} opts
 * @returns {{ lessons: string[], unmatched: boolean }}
 */
export function detectCorrection({ prompt, lessons, settings, state }) {
  const raw = String(prompt ?? '');
  if ([...raw].length > PROMPT_MAX) return { lessons: [], unmatched: false };
  const text = raw.toLowerCase();
  const worded = lessons.filter((l) => l.triggers.correctionWords.some((w) => text.includes(w.toLowerCase())));
  const triggered = new Set(sessionLessons({ lessons: worded, settings, state }).map((l) => l.id));
  const hit = worded.filter((l) => triggered.has(l.id));
  const active = state.wrote || state.touched.length > 0 || state.commands.length > 0;
  const unmatched = worded.length > 0 && hit.length === 0 && active && !state.reminded.includes(UNCLASSIFIED_KEY);
  return { lessons: hit.map((l) => l.id), unmatched };
}

const SECRET_PATTERNS = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{8,}/g,
  /(?<![A-Za-z0-9])xox[a-z]-[A-Za-z0-9-]{4,}/g,
  /[A-Za-z0-9+/_=-]{32,}/g,
];

/**
 * Replaces credential-looking substrings (`sk-…`, `AIza…`, `ghp_…`, `xox?-…`, runs of ≥ 32 base64 characters)
 * with `[redacted]`. @param {string} s @returns {string}
 */
export function redactSecrets(s) {
  return SECRET_PATTERNS.reduce((acc, re) => acc.replace(re, '[redacted]'), String(s));
}

/** A symptom as stored: secrets redacted, trimmed, cut to SYMPTOM_MAX characters (code points); null stays null. */
const cleanSymptom = (/** @type {string | null | undefined} */ s) =>
  (typeof s === 'string' ? [...redactSecrets(s).trim()].slice(0, SYMPTOM_MAX).join('') : null);

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** Local time as ISO 8601 with offset, e.g. 2026-11-27T01:02:03+08:00. @param {Date} d */
function localIso(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${date}T${time}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/** Ids of every well-formed line that has a string `id` (no other validation). @param {Store} store */
function takenIds(store) {
  let text;
  try { text = fs.readFileSync(fileOf(store), 'utf8'); } catch { return new Set(); }
  const ids = new Set();
  for (const line of text.split('\n')) {
    try { const o = JSON.parse(line); if (typeof o?.id === 'string') ids.add(o.id); } catch { /* skip */ }
  }
  return ids;
}

/** Appends one JSON line in a single write, starting a fresh line if a previous writer left half a line. */
function appendLine(/** @type {Store} */ store, /** @type {object} */ obj) {
  fs.mkdirSync(store.dir, { recursive: true });
  const file = fileOf(store);
  let lead = '';
  try {
    const { size } = fs.statSync(file);
    if (size > 0) {
      const fd = fs.openSync(file, 'r');
      try {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, size - 1);
        if (last[0] !== 0x0a) lead = '\n';
      } finally { fs.closeSync(fd); }
    }
  } catch { /* no file yet */ }
  fs.appendFileSync(file, `${lead}${JSON.stringify(obj)}\n`);
}

/**
 * Appends one correction (one whole line in a single append). Generates `id` (`c-YYYYMMDD-<4 hex>`, local date,
 * unique in the file) and `at` (local time with offset). `quote` is written only when `recordQuote` is true: the
 * prompt with secrets redacted, cut to 40 characters (code points). `symptom` is redacted and cut to 200 characters.
 * @param {Store} store @param {CorrectionInput} partial @param {{ recordQuote: boolean, prompt?: string }} opts
 * @returns {Correction}
 */
export function appendCorrection(store, partial, { recordQuote, prompt }) {
  const at = localIso(new Date());
  const day = at.slice(0, 10).replaceAll('-', '');
  const taken = takenIds(store);
  let id;
  do id = `c-${day}-${crypto.randomBytes(2).toString('hex')}`; while (taken.has(id));
  /** @type {Correction} */
  const entry = { v: 1, id, at, sessionId: partial.sessionId, lesson: partial.lesson, status: partial.status,
    files: [...partial.files], symptom: cleanSymptom(partial.symptom) };
  if (recordQuote) entry.quote = [...redactSecrets(String(prompt ?? '')).trim()].slice(0, QUOTE_MAX).join('');
  appendLine(store, entry);
  return entry;
}

/**
 * Labels an existing correction by appending `{"v":1,"ref":id,"status","lesson","symptom"}` (symptom redacted, ≤ 200 characters).
 * Throws CorrectionError (message names the id) when no correction has that id.
 * @param {Store} store @param {string} id
 * @param {{ lesson: string | null, status: CorrectionStatus, symptom?: string | null }} label
 */
export function labelCorrection(store, id, { lesson, status, symptom }) {
  if (!readCorrections(store).items.some((c) => c.id === id)) {
    throw new CorrectionError(`corrections: no correction with id "${id}" in ${fileOf(store)}`);
  }
  appendLine(store, { v: 1, ref: id, status, lesson, symptom: cleanSymptom(symptom) });
}

const isStr = (v) => typeof v === 'string';
const isStrOrNull = (v) => v === null || isStr(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @param {any} o @returns {o is Correction} */
const isEntry = (o) => isObj(o) && o.v === 1 && isStr(o.id) && ID_RE.test(o.id) && isStr(o.at) && isStr(o.sessionId)
  && isStrOrNull(o.lesson) && STATUSES.includes(o.status) && Array.isArray(o.files) && o.files.every(isStr)
  && isStrOrNull(o.symptom) && (o.quote === undefined || isStr(o.quote));

/** @param {any} o */
const isRef = (o) => isObj(o) && o.v === 1 && isStr(o.ref) && STATUSES.includes(o.status) && isStrOrNull(o.lesson)
  && (o.symptom === undefined || isStrOrNull(o.symptom));

/**
 * All corrections with labels folded in, in file order: a later ref wins on status and lesson, and a ref's non-null
 * symptom replaces the earlier one. Blank lines are ignored; malformed lines, repeated ids and refs to unknown ids
 * count in `skipped`. A missing file is empty. Never throws on file content.
 * @param {Store} store @returns {{ items: Correction[], skipped: number }}
 */
export function readCorrections(store) {
  let text;
  try { text = fs.readFileSync(fileOf(store), 'utf8'); } catch { return { items: [], skipped: 0 }; }
  /** @type {Map<string, Correction>} */
  const byId = new Map();
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { skipped++; continue; }
    if (isEntry(o) && !byId.has(o.id)) {
      byId.set(o.id, { ...o, files: [...o.files] });
    } else if (isRef(o) && byId.has(o.ref)) {
      const c = /** @type {Correction} */ (byId.get(o.ref));
      c.status = o.status;
      c.lesson = o.lesson;
      if (isStr(o.symptom)) c.symptom = o.symptom;
    } else {
      skipped++;
    }
  }
  return { items: [...byId.values()], skipped };
}
