// Lesson status (spec §8.4–8.6): confirmed corrections per lesson, escalation suggestions, guardian, relaxability,
// and the unclassified-corrections hint.
import { MODES } from './schema.mjs';
import { remedyState } from './settings.mjs';

/**
 * @typedef {import('./schema.mjs').Lesson} Lesson
 * @typedef {import('./settings.mjs').LessonSettings} LessonSettings
 * @typedef {import('./corrections.mjs').Correction} Correction
 * @typedef {{ id: string, title: string, confirmedInWindow: number, recentError: boolean,
 *   guardian: 'machine' | 'reviewer' | 'human' | 'none', suggestions: { remedy: string, to: 'warn' | 'enforce' }[],
 *   relaxable: boolean }} LessonStatus
 */

export const RELAX_DAYS = 90;
const DAY_MS = 86400000;
const rank = (/** @type {string} */ mode) => MODES.indexOf(/** @type {any} */ (mode));
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
/** Local calendar date of `d` as YYYY-MM-DD. @param {Date} d */
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * Status of each lesson, in input order. A correction counts when it is `confirmed`, names the lesson and its `at` is
 * no more than `windowDays` before `now`. Suggestions (escalation.suggest entries whose remedy's current mode is below
 * `to`) appear once the window count reaches the threshold; an `ifSymptom` entry also needs a counted correction whose
 * `symptom` contains that text; a `dismissed` date on or after today (local date of `now`) clears them. `relaxable`:
 * no confirmed correction in 90 days and some remedy is not off.
 * @param {{ lessons: Lesson[], settings: LessonSettings, corrections: Correction[], now: Date }} opts
 * @returns {LessonStatus[]}
 */
export function lessonStatus({ lessons, settings, corrections, now }) {
  const nowMs = now.getTime();
  const today = localDate(now);
  return lessons.map((lesson) => {
    const { windowDays, threshold, suggest } = lesson.escalation;
    const confirmed = corrections.filter((c) => c.status === 'confirmed' && c.lesson === lesson.id);
    const within = (/** @type {number} */ days) => confirmed.filter((c) => {
      const t = Date.parse(c.at);
      return Number.isFinite(t) && nowMs - t <= days * DAY_MS;
    });
    const inWindow = within(windowDays);
    const modes = new Map(lesson.remedies.map((r) => [r.id, remedyState(settings, lesson.id, r.id).mode]));
    const modeOf = (/** @type {string} */ id) => /** @type {string} */ (modes.get(id));
    const has = (/** @type {string} */ supervision, /** @type {(m: string) => boolean} */ ok) =>
      lesson.remedies.some((r) => r.supervision === supervision && ok(modeOf(r.id)));
    /** @type {LessonStatus['guardian']} */
    const guardian = has('human', (m) => m !== 'off') ? 'human'
      : has('machine', (m) => m === 'enforce') ? 'machine'
        : has('reviewer', (m) => m !== 'off') ? 'reviewer' : 'none';
    const dismissed = settings.dismissed[lesson.id];
    const symptomSeen = (/** @type {string} */ text) => inWindow.some((c) => typeof c.symptom === 'string' && c.symptom.includes(text));
    const suggestions = inWindow.length < threshold || (dismissed !== undefined && dismissed >= today) ? []
      : suggest.filter((s) => rank(modeOf(s.remedy)) < rank(s.to) && (s.ifSymptom === undefined || symptomSeen(s.ifSymptom)))
        .map((s) => ({ remedy: s.remedy, to: s.to }));
    return {
      id: lesson.id,
      title: lesson.title,
      confirmedInWindow: inWindow.length,
      recentError: inWindow.length > 0,
      guardian,
      suggestions,
      relaxable: within(RELAX_DAYS).length === 0 && [...modes.values()].some((m) => m !== 'off'),
    };
  });
}

/** Confirmed corrections that name no lesson, of any age. @param {Correction[]} corrections @returns {number} */
export function unclassifiedCount(corrections) {
  return corrections.filter((c) => c.status === 'confirmed' && c.lesson === null).length;
}

/** The hint shown when ≥ 2 corrections are unclassified (spec §8.6–8.7). @param {number} n @returns {string} */
export function unclassifiedHint(n) {
  return `有 ${n} 筆未歸類糾正。可安裝 pstack 的 correct 分析（見 trust-kit README），或請 Claude 依紀錄手動起草候選檔`;
}
