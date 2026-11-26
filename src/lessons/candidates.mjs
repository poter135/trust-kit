// Candidate files (<repoRoot>/.trust/candidates/<id>.json, format trust-kit/candidate@1): mining results (pstack
// /correct or drafted by hand) waiting for the user's accept/reject decision (spec §8.6–8.7).
import fs from 'node:fs';
import path from 'node:path';
import { LAYERS } from '../rules.mjs';
import { LessonError, SUPERVISIONS } from './schema.mjs';
import { activeLessons, loadLessonSettings } from './settings.mjs';
import { readCorrections } from './corrections.mjs';
import { requireAdopted, resolveStore } from './store.mjs';

export const CANDIDATES_DIR = '.trust/candidates';
export const CANDIDATE_FORMAT = 'trust-kit/candidate@1';
export const SOURCE_TOOLS = /** @type {const} */ (['pstack/correct', 'manual']);
export const DECISIONS = /** @type {const} */ (['accepted', 'rejected']);

/**
 * @typedef {{ correction: string } | { session: string, date: string }} Evidence
 * @typedef {{ layer: typeof LAYERS[number], supervision: typeof SUPERVISIONS[number], check?: string, condition: string }} Proposal
 * @typedef {{ format: typeof CANDIDATE_FORMAT, id: string, source: { tool: typeof SOURCE_TOOLS[number], version?: string, report?: string },
 *   summary: string, occurrences: number, evidence: Evidence[], matchesLesson: string | null, proposed: Proposal,
 *   decision: typeof DECISIONS[number] | null, decidedAt?: string }} Candidate
 */

const ID_RE = /^cand-\d{8}-[a-z0-9-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * Parses and validates one candidate file (spec §8.7). Unknown extra fields are allowed and kept.
 * @param {string} text @param {string} [label] used in error messages @returns {Candidate}
 */
export function parseCandidate(text, label = 'candidate') {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new LessonError('(root)', `invalid JSON (${e.message})`, 'make the file valid JSON', label);
  }
  const fail = (field, problem, fix) => { throw new LessonError(field, problem, fix, label); };
  const str = (v, field) => { if (!isStr(v)) fail(field, 'must be a non-empty string', `set "${field}" to a string`); return v; };
  const optStr = (v, field) => (v === undefined ? undefined : str(v, field));
  const oneOf = (v, allowed, field) => {
    if (!allowed.includes(v)) fail(field, `unknown value ${JSON.stringify(v)}`, `use one of: ${allowed.join(', ')}`);
    return v;
  };

  if (!isObj(raw)) fail('(root)', 'must be a JSON object', `wrap the candidate in { "format": "${CANDIDATE_FORMAT}", … }`);
  if (raw.format !== CANDIDATE_FORMAT) fail('format', `unsupported value ${JSON.stringify(raw.format)}`, `set "format": "${CANDIDATE_FORMAT}"`);
  const id = str(raw.id, 'id');
  if (!ID_RE.test(id)) fail('id', `"${id}" does not match cand-YYYYMMDD-<slug>`, 'use e.g. "cand-20261126-ui-copy-drift" (lowercase letters, digits, -)');

  if (!isObj(raw.source)) fail('source', 'must be an object', `set "source" to { "tool": "${SOURCE_TOOLS.join('" | "')}" }`);
  const source = { tool: oneOf(raw.source.tool, SOURCE_TOOLS, 'source.tool') };
  const version = optStr(raw.source.version, 'source.version');
  const report = optStr(raw.source.report, 'source.report');
  if (version !== undefined) source.version = version;
  if (report !== undefined) source.report = report;

  const summary = str(raw.summary, 'summary');
  if (!Number.isInteger(raw.occurrences) || raw.occurrences < 2) {
    fail('occurrences', `must be a whole number ≥ 2, got ${JSON.stringify(raw.occurrences)}`, 'only mistakes seen at least twice become candidates');
  }
  if (!Array.isArray(raw.evidence) || raw.evidence.length < 2) {
    fail('evidence', 'must be an array of at least 2 entries', 'list each occurrence as { "correction": "<id>" } or { "session": "<id>", "date": "YYYY-MM-DD" }');
  }
  /** @type {Evidence[]} */
  const evidence = raw.evidence.map((ev, i) => {
    const at = `evidence[${i}]`;
    if (isObj(ev) && ev.correction !== undefined) return { correction: str(ev.correction, `${at}.correction`) };
    if (isObj(ev) && isStr(ev.session) && typeof ev.date === 'string' && DATE.test(ev.date)) return { session: ev.session, date: ev.date };
    return fail(at, 'needs "correction", or "session" and "date" (YYYY-MM-DD)', `set ${at} to { "correction": "<id>" } or { "session": "<id>", "date": "YYYY-MM-DD" }`);
  });

  if (raw.matchesLesson !== null && !isStr(raw.matchesLesson)) {
    fail('matchesLesson', 'must be null or a lesson id', 'set "matchesLesson": null for a new kind of mistake, or the id of the lesson it matches');
  }
  const p = raw.proposed;
  if (!isObj(p)) fail('proposed', 'must be an object', 'set "proposed" to { "layer", "supervision", "condition" }');
  /** @type {Proposal} */
  const proposed = {
    layer: oneOf(p.layer, LAYERS, 'proposed.layer'),
    supervision: oneOf(p.supervision, SUPERVISIONS, 'proposed.supervision'),
    condition: str(p.condition, 'proposed.condition'),
  };
  const check = optStr(p.check, 'proposed.check');
  if (check !== undefined) proposed.check = check;

  if (raw.decision !== null) oneOf(raw.decision, DECISIONS, 'decision');
  if (raw.decidedAt !== undefined && raw.decidedAt !== null && !(typeof raw.decidedAt === 'string' && DATE.test(raw.decidedAt))) {
    fail('decidedAt', 'must be a date YYYY-MM-DD', 'set it with `trust-kit candidates decide`');
  }
  return {
    ...raw, format: CANDIDATE_FORMAT, id, source, summary, occurrences: raw.occurrences, evidence,
    matchesLesson: raw.matchesLesson, proposed, decision: raw.decision,
  };
}

/** Repo-relative paths of `.trust/candidates/*.json`, sorted; empty when the directory is missing. @param {string} repoRoot */
export function candidateFiles(repoRoot) {
  let names;
  try { names = fs.readdirSync(path.join(repoRoot, CANDIDATES_DIR)); } catch { return []; }
  return names.filter((n) => n.endsWith('.json')).sort().map((n) => `${CANDIDATES_DIR}/${n}`);
}

/**
 * Problems with the repo's candidate files, one self-contained line each (`<file>: <field>: <problem>. Fix: <fix>`);
 * empty means ok (also when there are none). Checks each file parses, is named `<id>.json`, every
 * `evidence[].correction` is in the corrections log, and a non-null `matchesLesson` is an active lesson id.
 * @param {{ repoRoot: string }} opts @returns {string[]}
 */
export function verifyCandidates({ repoRoot }) {
  const files = candidateFiles(repoRoot);
  if (files.length === 0) return [];
  const store = resolveStore(repoRoot);
  const known = new Set(store ? readCorrections(store).items.map((c) => c.id) : []);
  /** @type {Set<string> | null} */
  let lessonIds = null;
  let lessonsError = '';
  try {
    lessonIds = new Set(activeLessons({ repoRoot, settings: loadLessonSettings(repoRoot) }).map((l) => l.id));
  } catch (e) { lessonsError = e instanceof Error ? e.message : String(e); }

  /** @type {string[]} */
  const problems = [];
  for (const rel of files) {
    const problem = (field, what, fix) => problems.push(`${rel}: ${field}: ${what}. Fix: ${fix}`);
    let c;
    try {
      c = parseCandidate(fs.readFileSync(path.join(repoRoot, rel), 'utf8'), rel);
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    if (path.basename(rel) !== `${c.id}.json`) problem('id', `"${c.id}" does not match the file name`, `rename the file to ${CANDIDATES_DIR}/${c.id}.json`);
    c.evidence.forEach((ev, i) => {
      if ('correction' in ev && !known.has(ev.correction)) {
        problem(`evidence[${i}].correction`, `unknown correction id "${ev.correction}"`,
          'use an id from the corrections log (trust-kit corrections add prints one), or cite { "session", "date" } instead');
      }
    });
    if (c.matchesLesson !== null) {
      if (!lessonIds) problem('matchesLesson', `cannot check lesson "${c.matchesLesson}": ${lessonsError}`, 'fix the lesson files (trust-kit lessons verify)');
      else if (!lessonIds.has(c.matchesLesson)) {
        problem('matchesLesson', `unknown lesson id "${c.matchesLesson}"`, `use one of ${[...lessonIds].join(', ') || '(none)'}, or null for a new kind of mistake`);
      }
    }
  }
  return problems;
}

/**
 * Records the user's decision in `.trust/candidates/<id>.json` (`decision` and `decidedAt`; other fields and their
 * order kept; 2-space indent, trailing newline). Does not draft lesson content. Throws LessonError for an id that is not
 * `cand-YYYYMMDD-<slug>` (checked before any path is built), in a repo that has not adopted trust-kit, for a missing
 * or invalid file, and for an already decided candidate unless `force`.
 * @param {string} repoRoot @param {string} id @param {'accepted' | 'rejected'} decision @param {string} today YYYY-MM-DD
 * @param {{ force?: boolean }} [opts]
 * @returns {string | null} what to do next for an accepted candidate; null for a rejected one
 */
export function decideCandidate(repoRoot, id, decision, today, { force = false } = {}) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new LessonError('id', `"${id}" does not match cand-YYYYMMDD-<slug>`, 'pass a candidate id such as cand-20261126-ui-copy-drift',
      path.join(repoRoot, CANDIDATES_DIR));
  }
  const rel = `${CANDIDATES_DIR}/${id}.json`;
  const file = path.join(repoRoot, rel);
  requireAdopted(repoRoot, file);
  if (!DECISIONS.includes(/** @type {any} */ (decision))) throw new LessonError('decision', `unknown value ${JSON.stringify(decision)}`, `use one of: ${DECISIONS.join(', ')}`, rel);
  if (!DATE.test(today)) throw new LessonError('decidedAt', `"${today}" is not a date`, 'pass a date YYYY-MM-DD', rel);
  if (!fs.existsSync(file)) throw new LessonError('id', `no candidate "${id}"`, `check the id; candidates live in ${CANDIDATES_DIR}/<id>.json`, rel);
  const text = fs.readFileSync(file, 'utf8');
  const c = parseCandidate(text, rel);
  if (c.decision !== null && !force) {
    throw new LessonError('decision', `already decided "${c.decision}"${c.decidedAt ? ` on ${c.decidedAt}` : ''}`,
      'pass --force to overwrite the decision', rel);
  }
  const raw = JSON.parse(text);
  raw.decision = decision;
  raw.decidedAt = today;
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
  if (decision === 'rejected') return null;
  return c.matchesLesson === null
    ? `請起草專案條目 .trust/lessons/${id}.json（同條目格式），再跑 trust-kit lessons verify`
    : `請在條目 ${c.matchesLesson} 加入新症狀（symptoms）或 remedy，不另立條目，再跑 trust-kit lessons verify`;
}
