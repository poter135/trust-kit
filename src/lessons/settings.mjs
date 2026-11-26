// Project lesson settings (<repoRoot>/.trust/lessons.json): stack, path overrides, remedy modes, disabled lessons.
import fs from 'node:fs';
import path from 'node:path';
import picomatch from '../../vendor/picomatch/index.js';
import { LessonError, MODES, parseLesson } from './schema.mjs';
import { loadLibrary, LIBRARY_DIR } from './library.mjs';
import { loadRules, RULES_FILE } from '../rules.mjs';
import { requireAdopted } from './store.mjs';

export const SETTINGS_FILE = '.trust/lessons.json';
export const STACKS = /** @type {const} */ (['flutter', 'web']);
export const DEFAULT_LOCAL = Object.freeze(['.trust/lessons/*.json']);

/**
 * @typedef {typeof STACKS[number]} Stack
 * @typedef {{ mode: typeof MODES[number], rule?: string }} RemedySetting
 * @typedef {{ version: 1, stack: Stack[], paths: Record<string, Partial<Record<Stack, string[]>>>,
 *   remedies: Record<string, Record<string, RemedySetting>>, disabled: string[], dismissed: Record<string, string>,
 *   recordQuote: boolean, local: string[], error?: string }} LessonSettings
 *   `error` is set when the settings file exists but is invalid; the other fields are then the defaults.
 */

const KEYS = ['version', 'stack', 'paths', 'remedies', 'disabled', 'dismissed', 'recordQuote', 'local'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** YYYY-MM-DD naming a real calendar day. @param {string} s */
const isRealDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return DATE.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * Validates settings text; returns only the keys the file sets.
 * @param {string} text @param {string} label @returns {Partial<LessonSettings>}
 */
function parsePartial(text, label) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new LessonError('(root)', `invalid JSON (${e.message})`, 'make the file valid JSON', label);
  }
  const fail = (field, problem, fix) => { throw new LessonError(field, problem, fix, label); };
  const strList = (v, field) => {
    if (!Array.isArray(v)) fail(field, 'must be an array of strings', `set "${field}" to an array of strings`);
    v.forEach((s, i) => { if (!isStr(s)) fail(`${field}[${i}]`, 'must be a non-empty string', `make ${field}[${i}] a string`); });
    return [...v];
  };
  const objOf = (v, field, each) => {
    if (!isObj(v)) fail(field, 'must be an object', `set "${field}" to an object`);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, each(x, `${field}.${k}`, k)]));
  };
  if (!isObj(raw)) fail('(root)', 'must be a JSON object', 'wrap the file in { "version": 1 }');
  for (const k of Object.keys(raw)) {
    if (!KEYS.includes(k)) fail(k, 'unknown key', `remove it; allowed keys: ${KEYS.join(', ')}`);
  }
  if (raw.version !== 1) fail('version', `unsupported value ${JSON.stringify(raw.version)}`, 'set "version": 1');
  /** @type {Partial<LessonSettings>} */
  const out = { version: 1 };
  if ('stack' in raw) {
    out.stack = strList(raw.stack, 'stack');
    out.stack.forEach((s, i) => {
      if (!STACKS.includes(/** @type {any} */ (s))) fail(`stack[${i}]`, `unknown stack "${s}"`, `use one of ${STACKS.join(', ')}`);
    });
  }
  if ('paths' in raw) {
    out.paths = objOf(raw.paths, 'paths', (byStack, field) => objOf(byStack, field, (globs, f, stack) => {
      if (!STACKS.includes(/** @type {any} */ (stack))) fail(f, `unknown stack "${stack}"`, `use one of ${STACKS.join(', ')}`);
      return strList(globs, f);
    }));
  }
  if ('remedies' in raw) {
    out.remedies = objOf(raw.remedies, 'remedies', (byRemedy, field) => objOf(byRemedy, field, (r, f) => {
      if (!isObj(r)) fail(f, 'must be an object', `set ${f} to { "mode": "off"|"warn"|"enforce", "rule"?: "<rule id>" }`);
      for (const k of Object.keys(r)) if (k !== 'mode' && k !== 'rule') fail(`${f}.${k}`, 'unknown key', 'allowed keys: mode, rule');
      if (!MODES.includes(r.mode)) fail(`${f}.mode`, `must be one of ${MODES.join(', ')}`, `set "mode" to ${MODES.join(' / ')}`);
      if ('rule' in r && !isStr(r.rule)) fail(`${f}.rule`, 'must be a non-empty string', `set "rule" to a rule id in ${RULES_FILE}`);
      return 'rule' in r ? { mode: r.mode, rule: r.rule } : { mode: r.mode };
    }));
  }
  if ('disabled' in raw) out.disabled = strList(raw.disabled, 'disabled');
  if ('dismissed' in raw) {
    out.dismissed = objOf(raw.dismissed, 'dismissed', (d, f) => {
      if (typeof d !== 'string' || !DATE.test(d)) fail(f, 'must be a date YYYY-MM-DD', `set ${f} to e.g. "2026-12-31"`);
      return d;
    });
  }
  if ('recordQuote' in raw) {
    if (typeof raw.recordQuote !== 'boolean') fail('recordQuote', 'must be true or false', 'set "recordQuote": false');
    out.recordQuote = raw.recordQuote;
  }
  if ('local' in raw) {
    out.local = strList(raw.local, 'local');
    out.local.forEach((g, i) => {
      if (path.posix.isAbsolute(g) || path.win32.isAbsolute(g) || g.split(/[\\/]/).includes('..')) {
        fail(`local[${i}]`, `"${g}" leaves the repo (absolute path or ".." segment)`, 'use a repo-relative glob such as ".trust/lessons/*.json"');
      }
    });
  }
  return out;
}

/** Settings with every field at its default and the given stack. @param {Stack[]} stack @returns {LessonSettings} */
const defaults = (stack) => ({ version: 1, stack, paths: {}, remedies: {}, disabled: [], dismissed: {}, recordQuote: false, local: [...DEFAULT_LOCAL] });

/**
 * Parses and validates settings text; omitted fields take their defaults (`stack` defaults to []).
 * @param {string} text @param {string} label used in error messages @returns {LessonSettings}
 */
export function parseLessonSettings(text, label) {
  return { ...defaults([]), ...parsePartial(text, label) };
}

/** pubspec.yaml → flutter; package.json or *.html at the root or in public/ → web. @param {string} repoRoot @returns {Stack[]} */
function detectStack(repoRoot) {
  /** @type {Stack[]} */
  const stack = [];
  if (fs.existsSync(path.join(repoRoot, 'pubspec.yaml'))) stack.push('flutter');
  const hasHtml = (dir) => { try { return fs.readdirSync(dir).some((f) => f.endsWith('.html')); } catch { return false; } };
  if (fs.existsSync(path.join(repoRoot, 'package.json')) || hasHtml(repoRoot) || hasHtml(path.join(repoRoot, 'public'))) stack.push('web');
  return stack;
}

/**
 * Loads <repoRoot>/.trust/lessons.json. Missing file → defaults with a detected stack; a file without `stack` also
 * gets the detected stack. An invalid file never throws: the defaults are returned with `error` set to the problem
 * (file path, field path and fix).
 * @param {string} repoRoot @returns {LessonSettings}
 */
export function loadLessonSettings(repoRoot) {
  const file = path.join(repoRoot, SETTINGS_FILE);
  const base = defaults(detectStack(repoRoot));
  if (!fs.existsSync(file)) return base;
  try {
    return { ...base, ...parsePartial(fs.readFileSync(file, 'utf8'), file) };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

const SKIP_DIRS = new Set(['.git', 'node_modules']);

/** Repo-relative POSIX paths of files under `rel`, recursively. @param {string} repoRoot @param {string} rel */
function walk(repoRoot, rel) {
  /** @type {string[]} */
  const out = [];
  let entries;
  try { entries = fs.readdirSync(path.join(repoRoot, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...walk(repoRoot, child)); } else if (e.isFile()) out.push(child);
  }
  return out;
}

/** Project lesson files matching the `local` globs (repo-relative POSIX paths), sorted. @param {string} repoRoot @param {string[]} globs */
export function localFiles(repoRoot, globs) {
  const files = new Set();
  for (const glob of globs) {
    const isMatch = picomatch(glob, { dot: true });
    for (const f of walk(repoRoot, picomatch.scan(glob).base)) if (isMatch(f)) files.add(f);
  }
  return [...files].sort();
}

/**
 * Every lesson known to the project, disabled ones included: the library plus project lessons (`local`), a project
 * lesson replacing a library lesson with the same id. Sorted by id. Throws LessonError on an invalid or duplicate file.
 * @param {{ repoRoot: string, settings: LessonSettings, libraryDir?: string }} opts
 * @returns {import('./schema.mjs').Lesson[]}
 */
function allLessons({ repoRoot, settings, libraryDir = LIBRARY_DIR }) {
  const byId = new Map(loadLibrary(libraryDir).map((l) => [l.id, l]));
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const rel of localFiles(repoRoot, settings.local)) {
    const lesson = parseLesson(fs.readFileSync(path.join(repoRoot, rel), 'utf8'), rel);
    const prev = seen.get(lesson.id);
    if (prev) throw new LessonError('id', `duplicate lesson id "${lesson.id}" (also in ${prev})`, 'give each project lesson a unique id', rel);
    seen.set(lesson.id, rel);
    byId.set(lesson.id, lesson);
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Lessons active in this project: library + project lessons (project wins on id), minus `disabled`. Sorted by id.
 * Throws LessonError on an invalid or duplicate lesson file.
 * @param {{ repoRoot: string, settings: LessonSettings, libraryDir?: string }} opts defaults libraryDir to LIBRARY_DIR
 * @returns {import('./schema.mjs').Lesson[]}
 */
export function activeLessons(opts) {
  const disabled = new Set(opts.settings.disabled);
  return allLessons(opts).filter((l) => !disabled.has(l.id));
}

/**
 * A remedy's state in this project. Unconfigured → `{ mode: 'off', configured: false }`: the project has no check
 * for it; callers show the lesson's `defaultMode` as the suggestion.
 * @param {LessonSettings} settings @param {string} lessonId @param {string} remedyId
 * @returns {{ mode: typeof MODES[number], rule?: string, configured: boolean }}
 */
export function remedyState(settings, lessonId, remedyId) {
  const r = settings.remedies[lessonId]?.[remedyId];
  return r ? { ...r, configured: true } : { mode: 'off', configured: false };
}

/** @typedef {{ field: string, what: string, fix: string }} Problem */

/** Rules of .trust/rules.json by id, or the error that stopped them loading. @param {string} repoRoot */
function rulesById(repoRoot) {
  try { return { rules: new Map(loadRules(repoRoot).rules.map((r) => [r.id, r])), error: '' }; } catch (e) {
    return { rules: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/** @param {string} field @param {string} id @param {Map<string, any>} byId @returns {Problem} */
const unknownLesson = (field, id, byId) => ({ field, what: `unknown lesson id "${id}"`,
  fix: `use one of ${[...byId.keys()].join(', ') || '(none)'}, or remove it` });

/**
 * The problem with one remedy setting, or null: the lesson and remedy ids exist, and a warn/enforce remedy names a
 * rule whose status is `enforced` in .trust/rules.json.
 * @param {Map<string, import('./schema.mjs').Lesson>} byId @param {string} lessonId @param {string} remedyId
 * @param {RemedySetting} r @param {ReturnType<typeof rulesById>} rulesInfo @returns {Problem | null}
 */
function remedyProblem(byId, lessonId, remedyId, r, rulesInfo) {
  const lesson = byId.get(lessonId);
  if (!lesson) return unknownLesson(`remedies.${lessonId}`, lessonId, byId);
  const field = `remedies.${lessonId}.${remedyId}`;
  if (!lesson.remedies.some((x) => x.id === remedyId)) {
    return { field, what: `unknown remedy id "${remedyId}" for lesson "${lessonId}"`,
      fix: `use one of ${lesson.remedies.map((x) => x.id).join(', ')}, or remove it` };
  }
  if (r.mode === 'off') return null;
  if (!r.rule) {
    return { field, what: `mode "${r.mode}" has no "rule"`,
      fix: `add "rule": "<id>" naming its enforced check in ${RULES_FILE}, or set "mode": "off"` };
  }
  const { rules, error } = rulesInfo;
  const rule = rules?.get(r.rule);
  if (!rules) return { field: `${field}.rule`, what: `cannot check rule "${r.rule}": ${error}`, fix: `fix ${RULES_FILE}` };
  if (!rule) {
    return { field: `${field}.rule`, what: `rule "${r.rule}" is not in ${RULES_FILE}`,
      fix: `register rule "${r.rule}" in ${RULES_FILE} with status "enforced", or set "mode": "off"` };
  }
  if (rule.status !== 'enforced') {
    return { field: `${field}.rule`, what: `rule "${r.rule}" has status "${rule.status}", not "enforced"`,
      fix: 'implement its check and set its status to "enforced" (see trust-kit rules verify), or set "mode": "off"' };
  }
  return null;
}

/**
 * Problems with the project's lesson settings, one self-contained line each (`<file>: <field>: <problem>. Fix: <fix>`);
 * empty means ok. Checks the file parses, every referenced lesson and remedy id exists, and every warn/enforce remedy
 * names a rule whose status is `enforced` in .trust/rules.json.
 * @param {{ repoRoot: string, libraryDir?: string }} opts @returns {string[]}
 */
export function verifyLessonSettings({ repoRoot, libraryDir = LIBRARY_DIR }) {
  const settings = loadLessonSettings(repoRoot);
  if (settings.error) return [settings.error];
  const label = path.join(repoRoot, SETTINGS_FILE);
  let lessons;
  try {
    lessons = allLessons({ repoRoot, settings, libraryDir });
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  const byId = new Map(lessons.map((l) => [l.id, l]));
  /** @type {Problem[]} */
  const found = [];
  for (const id of Object.keys(settings.paths)) if (!byId.has(id)) found.push(unknownLesson(`paths.${id}`, id, byId));
  settings.disabled.forEach((id, i) => { if (!byId.has(id)) found.push(unknownLesson(`disabled[${i}]`, id, byId)); });
  for (const id of Object.keys(settings.dismissed)) if (!byId.has(id)) found.push(unknownLesson(`dismissed.${id}`, id, byId));
  const rulesInfo = rulesById(repoRoot);
  for (const [lessonId, byRemedy] of Object.entries(settings.remedies)) {
    if (!byId.has(lessonId)) { found.push(unknownLesson(`remedies.${lessonId}`, lessonId, byId)); continue; }
    for (const [remedyId, r] of Object.entries(byRemedy)) {
      const p = remedyProblem(byId, lessonId, remedyId, r, rulesInfo);
      if (p) found.push(p);
    }
  }
  return found.map((p) => `${label}: ${p.field}: ${p.what}. Fix: ${p.fix}`);
}

/**
 * Applies `edit` to the raw settings object, lets `check` reject the result (it throws LessonError), then writes it
 * back (2-space indent, other fields kept). Nothing is written when anything fails. Refuses in a repo that has not
 * adopted trust-kit (no trust.config.json and no .trust/ directory) and when the existing file is invalid.
 * @param {string} repoRoot @param {(raw: Record<string, any>) => void} edit
 * @param {(next: LessonSettings, byId: Map<string, import('./schema.mjs').Lesson>, file: string) => void} check
 */
function writeSettings(repoRoot, edit, check) {
  const file = path.join(repoRoot, SETTINGS_FILE);
  requireAdopted(repoRoot, file);
  /** @type {Record<string, any>} */
  let raw = { version: 1 };
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    parsePartial(text, file);
    raw = JSON.parse(text);
  }
  edit(raw);
  /** @type {LessonSettings} */
  const next = { ...defaults(detectStack(repoRoot)), ...parsePartial(JSON.stringify(raw), file) };
  check(next, new Map(allLessons({ repoRoot, settings: next }).map((l) => [l.id, l])), file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
}

/** Throws the problem as a LessonError. @param {Problem | null} p @param {string} file */
const throwIf = (p, file) => { if (p) throw new LessonError(p.field, p.what, p.fix, file); };

/**
 * Sets one remedy's mode (and rule, when given; an existing rule is kept otherwise) in .trust/lessons.json, creating
 * the file when missing. Checks the result first and writes nothing on a problem: the lesson (library or project,
 * disabled ones included) and its remedy must exist, and warn/enforce needs a rule whose status is `enforced` in
 * .trust/rules.json. Throws LessonError for that, an invalid mode, an invalid existing file or a non-adopted repo.
 * @param {string} repoRoot @param {string} lessonId @param {string} remedyId @param {string} mode @param {string} [rule]
 */
export function setRemedyMode(repoRoot, lessonId, remedyId, mode, rule) {
  if (!MODES.includes(/** @type {any} */ (mode))) {
    throw new LessonError(`remedies.${lessonId}.${remedyId}.mode`, `unknown mode "${mode}"`, `use one of ${MODES.join(', ')}`,
      path.join(repoRoot, SETTINGS_FILE));
  }
  writeSettings(repoRoot, (raw) => {
    if (!isObj(raw.remedies)) raw.remedies = {};
    if (!isObj(raw.remedies[lessonId])) raw.remedies[lessonId] = {};
    const prev = raw.remedies[lessonId][remedyId];
    const keep = rule ?? (isObj(prev) ? prev.rule : undefined);
    raw.remedies[lessonId][remedyId] = keep === undefined ? { mode } : { mode, rule: keep };
  }, (next, byId, file) => {
    throwIf(remedyProblem(byId, lessonId, remedyId, next.remedies[lessonId][remedyId], rulesById(repoRoot)), file);
  });
}

/**
 * Records that the user declined a lesson's suggestions until `until` (YYYY-MM-DD) in .trust/lessons.json, creating
 * the file when missing. Writes nothing and throws LessonError for an unknown lesson id, a malformed or impossible
 * date, an invalid existing file or a non-adopted repo.
 * @param {string} repoRoot @param {string} lessonId @param {string} until
 */
export function dismissLesson(repoRoot, lessonId, until) {
  if (!isRealDate(until)) {
    throw new LessonError(`dismissed.${lessonId}`, `"${until}" is not a date`, 'pass --until YYYY-MM-DD, e.g. 2026-12-31',
      path.join(repoRoot, SETTINGS_FILE));
  }
  writeSettings(repoRoot, (raw) => {
    if (!isObj(raw.dismissed)) raw.dismissed = {};
    raw.dismissed[lessonId] = until;
  }, (next, byId, file) => {
    if (!byId.has(lessonId)) throwIf(unknownLesson(`dismissed.${lessonId}`, lessonId, byId), file);
  });
}
