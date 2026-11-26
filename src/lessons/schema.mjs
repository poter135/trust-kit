// Lesson file schema (lessons/<id>.json): one recurring mistake, its triggers, symptoms and remedies.
import { LAYERS } from '../rules.mjs';

export const SUPERVISIONS = /** @type {const} */ (['machine', 'reviewer', 'human']);
export const MODES = /** @type {const} */ (['off', 'warn', 'enforce']);
export const SUGGEST_TO = /** @type {const} */ (['warn', 'enforce']);
export const DEFAULT_WINDOW_DAYS = 30;
export const DEFAULT_THRESHOLD = 2;

/**
 * @typedef {{ id: string, strength: typeof LAYERS[number], supervision: typeof SUPERVISIONS[number],
 *   defaultMode: typeof MODES[number], condition: string, setup: string }} Remedy
 * @typedef {{ paths?: Record<string, string[]>, commands?: string[], sessionStart?: boolean, correctionWords: string[] }} Triggers
 * @typedef {{ remedy: string, to: typeof SUGGEST_TO[number], ifSymptom?: string }} Suggestion
 * @typedef {{ windowDays: number, threshold: number, suggest: Suggestion[] }} Escalation
 * @typedef {{ version: 1, id: string, title: string, when: string, triggers: Triggers, symptoms: string[],
 *   remedies: Remedy[], escalation: Escalation }} Lesson
 */

export class LessonError extends Error {
  /** @param {string} field @param {string} problem @param {string} fix @param {string} label */
  constructor(field, problem, fix, label) {
    super(`${label}: ${field}: ${problem}. Fix: ${fix}`);
    this.name = 'LessonError';
    this.field = field;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * Parses and validates one lesson file. @param {string} text @param {string} [label] used in error messages
 * @returns {Lesson}
 */
export function parseLesson(text, label = 'lesson') {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new LessonError('(root)', `invalid JSON (${e.message})`, 'make the file valid JSON', label);
  }
  const fail = (field, problem, fix) => { throw new LessonError(field, problem, fix, label); };
  const str = (v, field) => { if (!isStr(v)) fail(field, 'must be a non-empty string', `set "${field}" to a string`); return v; };
  const strList = (v, field, { nonEmpty = false } = {}) => {
    if (!Array.isArray(v)) fail(field, 'must be an array of strings', `set "${field}" to [ "…" ]`);
    if (nonEmpty && v.length === 0) fail(field, 'must not be empty', `add at least one entry to "${field}"`);
    return v.map((s, i) => str(s, `${field}[${i}]`));
  };
  const posInt = (v, field, dflt) => {
    if (v === undefined) return dflt;
    if (!Number.isInteger(v) || v < 1) fail(field, `must be a positive integer, got ${JSON.stringify(v)}`, `set a whole number ≥ 1 or remove the field (default ${dflt})`);
    return v;
  };
  const oneOf = (v, allowed, field) => {
    if (!allowed.includes(v)) fail(field, `unknown value ${JSON.stringify(v)}`, `use one of: ${allowed.join(', ')}`);
    return v;
  };

  if (!isObj(raw)) fail('(root)', 'must be a JSON object', 'wrap the lesson in { "version": 1, "id": … }');
  if (raw.version !== 1) fail('version', `unsupported value ${JSON.stringify(raw.version)}`, 'set "version": 1');
  const id = str(raw.id, 'id');
  const title = str(raw.title, 'title');
  const when = str(raw.when, 'when');

  // triggers
  const t = raw.triggers;
  if (!isObj(t)) fail('triggers', 'must be an object', 'set "triggers" to { "paths" | "commands" | "sessionStart", "correctionWords" }');
  /** @type {Triggers} */
  const triggers = { correctionWords: strList(t.correctionWords, 'triggers.correctionWords') };
  if (t.paths !== undefined) {
    if (!isObj(t.paths)) fail('triggers.paths', 'must be an object of stack → glob list', 'set e.g. "paths": { "web": ["**/*.css"] }');
    triggers.paths = Object.fromEntries(Object.entries(t.paths)
      .map(([stack, globs]) => [stack, strList(globs, `triggers.paths.${stack}`, { nonEmpty: true })]));
  }
  if (t.commands !== undefined) {
    triggers.commands = strList(t.commands, 'triggers.commands').map((re, i) => {
      try {
        new RegExp(re);
      } catch (e) {
        fail(`triggers.commands[${i}]`, `invalid regular expression (${e.message})`, 'write a valid JavaScript regular expression');
      }
      return re;
    });
  }
  if (t.sessionStart !== undefined) {
    if (typeof t.sessionStart !== 'boolean') fail('triggers.sessionStart', 'must be a boolean', 'set true or remove the field');
    triggers.sessionStart = t.sessionStart;
  }
  const hasTrigger = (triggers.paths && Object.keys(triggers.paths).length > 0)
    || (triggers.commands && triggers.commands.length > 0) || triggers.sessionStart === true;
  if (!hasTrigger) fail('triggers', 'needs at least one trigger kind', 'add non-empty "paths" or "commands", or "sessionStart": true');

  const symptoms = strList(raw.symptoms, 'symptoms', { nonEmpty: true });

  // remedies
  if (!Array.isArray(raw.remedies) || raw.remedies.length === 0) fail('remedies', 'must be a non-empty array', 'add at least one remedy');
  const remedyIds = new Set();
  /** @type {Remedy[]} */
  const remedies = raw.remedies.map((r, i) => {
    const at = `remedies[${i}]`;
    if (!isObj(r)) fail(at, 'must be an object', `make ${at} an object { id, strength, supervision, defaultMode, condition, setup }`);
    const rid = str(r.id, `${at}.id`);
    if (remedyIds.has(rid)) fail(`${at}.id`, `duplicate remedy id "${rid}"`, 'give each remedy a unique id');
    remedyIds.add(rid);
    return {
      id: rid,
      strength: oneOf(r.strength, LAYERS, `${at}.strength`),
      supervision: oneOf(r.supervision, SUPERVISIONS, `${at}.supervision`),
      defaultMode: oneOf(r.defaultMode, MODES, `${at}.defaultMode`),
      condition: str(r.condition, `${at}.condition`),
      setup: str(r.setup, `${at}.setup`),
    };
  });

  // escalation (optional; defaults 30 days / 2 corrections / no suggestions)
  const e = raw.escalation ?? {};
  if (!isObj(e)) fail('escalation', 'must be an object', 'set "escalation" to { windowDays, threshold, suggest } or remove it');
  if (e.suggest !== undefined && !Array.isArray(e.suggest)) fail('escalation.suggest', 'must be an array', 'set "suggest": []');
  /** @type {Escalation} */
  const escalation = {
    windowDays: posInt(e.windowDays, 'escalation.windowDays', DEFAULT_WINDOW_DAYS),
    threshold: posInt(e.threshold, 'escalation.threshold', DEFAULT_THRESHOLD),
    suggest: (e.suggest ?? []).map((s, i) => {
      const at = `escalation.suggest[${i}]`;
      if (!isObj(s)) fail(at, 'must be an object', `make ${at} an object { remedy, to }`);
      const remedy = str(s.remedy, `${at}.remedy`);
      if (!remedyIds.has(remedy)) fail(`${at}.remedy`, `unknown remedy "${remedy}"`, `use one of: ${[...remedyIds].join(', ')}`);
      /** @type {Suggestion} */
      const out = { remedy, to: oneOf(s.to, SUGGEST_TO, `${at}.to`) };
      if (s.ifSymptom !== undefined) out.ifSymptom = str(s.ifSymptom, `${at}.ifSymptom`);
      return out;
    }),
  };

  return { version: 1, id, title, when, triggers, symptoms, remedies, escalation };
}
