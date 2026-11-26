import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectCorrection, appendCorrection, labelCorrection, readCorrections, redactSecrets, UNCLASSIFIED_KEY,
} from '../../src/lessons/corrections.mjs';
import { loadLibrary, LIBRARY_DIR } from '../../src/lessons/library.mjs';
import { parseLessonSettings } from '../../src/lessons/settings.mjs';
import { makeRepo, commit } from '../redgreen/helpers.mjs';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'trust-kit.mjs');
const lessons = loadLibrary(LIBRARY_DIR);
const settings = parseLessonSettings(JSON.stringify({ version: 1, stack: ['web'] }), 'test');
const state = (over = {}) => ({ reminded: [], touched: [], commands: [], wrote: false, ...over });
const detect = (prompt, over) => detectCorrection({ prompt, lessons, settings, state: state(over) });

/** A temp store dir (not a git repo; the functions only use `dir`). */
function withStore(fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-corr-')));
  try { return fn({ repoRoot: dir, adopted: true, dir: path.join(dir, '.trust') }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const file = (store) => path.join(store.dir, 'corrections.jsonl');
const lines = (store) => fs.readFileSync(file(store), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const base = { sessionId: 's1', lesson: 'frontend-regression', status: 'unconfirmed', files: ['public/style.css'], symptom: null };

test('keyword plus touched frontend file records frontend-regression', () => {
  assert.deepEqual(detect('這頁又跑版了', { touched: ['public/style.css'] }), { lessons: ['frontend-regression'], unmatched: false });
  assert.deepEqual(detect('It REGRESSED again', { touched: ['src/App.tsx'] }), { lessons: ['frontend-regression'], unmatched: false });
});

test('keyword without touched file does not record that lesson; marks unmatched', () => {
  assert.deepEqual(detect('這頁又跑版了', { touched: ['README.md'] }), { lessons: [], unmatched: true });
});

test('unmatched needs session activity, once per session; long prompts are never corrections', () => {
  // no activity (nothing written, touched or run) → an ordinary question, not a correction.
  assert.deepEqual(detect('我看不到 build 的 log，是不是 stack overflow 了'), { lessons: [], unmatched: false });
  assert.deepEqual(detect('這頁又跑版了'), { lessons: [], unmatched: false });
  assert.deepEqual(detect('這頁又跑版了', { wrote: true }), { lessons: [], unmatched: true });
  // already captured one unclassified correction this session → no second one.
  assert.deepEqual(detect('這頁又跑版了', { touched: ['README.md'], reminded: [UNCLASSIFIED_KEY] }), { lessons: [], unmatched: false });
  assert.equal(UNCLASSIFIED_KEY, 'unclassified');
  // > 2000 characters (pasted content) → nothing at all, even a matching lesson.
  const long = `這頁又跑版了 ${'x'.repeat(2000)}`;
  assert.deepEqual(detect(long, { touched: ['public/style.css'] }), { lessons: [], unmatched: false });
  assert.deepEqual(detect(`這頁又跑版了${'字'.repeat(1994)}`, { touched: ['public/style.css'] }).lessons, ['frontend-regression']);
});

test('no correction word → nothing, not unmatched', () => {
  assert.deepEqual(detect('looks great, thanks', { touched: ['public/style.css'], wrote: true }), { lessons: [], unmatched: false });
});

test('commands lesson needs a matching command; sessionStart lesson needs a write', () => {
  assert.deepEqual(detect('你沒測吧', { commands: ['git push origin main'] }).lessons, ['unverified-done']);
  assert.deepEqual(detect('你沒測吧', { commands: ['ls'] }), { lessons: [], unmatched: true });
  // stale-main: sessionStart + commands; either qualifies it.
  assert.deepEqual(detect('沒同步', { wrote: true }).lessons, ['stale-main']);
  assert.deepEqual(detect('沒同步', { commands: ['git merge x'] }).lessons, ['stale-main']);
  assert.deepEqual(detect('沒同步'), { lessons: [], unmatched: false });
});

test('quote omitted when recordQuote false; redacted and ≤40 chars when true', () => withStore((store) => {
  const prompt = `跑版了 key sk-abcdefghijklmnop1234 then ${'字'.repeat(60)}`;
  const a = appendCorrection(store, base, { recordQuote: false, prompt });
  assert.equal('quote' in a, false);
  const b = appendCorrection(store, base, { recordQuote: true, prompt });
  assert.ok([...b.quote].length <= 40, b.quote);
  assert.ok(b.quote.startsWith('跑版了 key [redacted] then 字'), b.quote);
  assert.ok(!b.quote.includes('sk-'));
  const [la, lb] = lines(store);
  assert.equal('quote' in la, false);
  assert.equal(lb.quote, b.quote);
  assert.match(a.id, /^c-\d{8}-[0-9a-f]{4}$/);
  assert.notEqual(a.id, b.id);
  assert.match(a.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.equal(a.id.slice(2, 10), a.at.slice(0, 10).replaceAll('-', ''));
  assert.deepEqual(la, a);
  assert.deepEqual(a, { v: 1, id: a.id, at: a.at, ...base });
}));

test('symptom is redacted and capped at 200 characters on add and on label', () => withStore((store) => {
  const symptom = `按鈕溢出 token sk-abcdefghijklmnop1234 ${'字'.repeat(300)}`;
  const a = appendCorrection(store, { ...base, symptom }, { recordQuote: false });
  assert.ok(!a.symptom.includes('sk-'), a.symptom);
  assert.ok(a.symptom.startsWith('按鈕溢出 token [redacted] 字'), a.symptom);
  assert.equal([...a.symptom].length, 200);
  labelCorrection(store, a.id, { lesson: 'frontend-regression', status: 'confirmed', symptom });
  const ref = lines(store)[1];
  assert.ok(!ref.symptom.includes('sk-'), ref.symptom);
  assert.equal([...ref.symptom].length, 200);
  assert.equal(readCorrections(store).items[0].symptom, ref.symptom);
  assert.equal(appendCorrection(store, { ...base, symptom: '  短  ' }, { recordQuote: false }).symptom, '短');
}));

test('redactSecrets masks token-looking strings and leaves prose alone', () => {
  for (const s of ['sk-proj-abc123DEF456', 'AIzaSyA1234567890abcdefgh', 'ghp_0123456789abcdefABCDEF', 'xoxb-1234-5678-abcdef',
    'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5']) {
    assert.equal(redactSecrets(`token ${s} end`), 'token [redacted] end', s);
  }
  assert.equal(redactSecrets('the risk-free task-list is fine'), 'the risk-free task-list is fine');
});

test('label appends a ref line and readCorrections folds it to confirmed', () => withStore((store) => {
  const c = appendCorrection(store, base, { recordQuote: false });
  labelCorrection(store, c.id, { lesson: 'frontend-regression', status: 'confirmed', symptom: '溢出' });
  const raw = lines(store);
  assert.equal(raw.length, 2);
  assert.deepEqual(raw[1], { v: 1, ref: c.id, status: 'confirmed', lesson: 'frontend-regression', symptom: '溢出' });
  const { items, skipped } = readCorrections(store);
  assert.equal(skipped, 0);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'confirmed');
  assert.equal(items[0].symptom, '溢出');
  labelCorrection(store, c.id, { lesson: null, status: 'dismissed' });
  const later = readCorrections(store).items[0];
  assert.equal(later.status, 'dismissed');
  assert.equal(later.lesson, null);
  assert.equal(later.symptom, '溢出', 'a ref without a symptom keeps the earlier one');
  assert.throws(() => labelCorrection(store, 'c-20990101-ffff', { lesson: null, status: 'dismissed' }), /c-20990101-ffff/);
}));

test('readCorrections skips a half-written line and counts it', () => withStore((store) => {
  const c = appendCorrection(store, base, { recordQuote: false });
  fs.appendFileSync(file(store), '{"v":1,"id":"c-2026');
  fs.appendFileSync(file(store), '\n["not","an","entry"]\n\n');
  fs.appendFileSync(file(store), `${JSON.stringify({ v: 1, ref: 'c-20990101-0000', status: 'confirmed', lesson: null, symptom: null })}\n`);
  const d = appendCorrection(store, { ...base, lesson: null }, { recordQuote: false });
  const { items, skipped } = readCorrections(store);
  assert.deepEqual(items.map((i) => i.id), [c.id, d.id]);
  assert.equal(skipped, 3);
}));

test('readCorrections on a missing file is empty', () => withStore((store) => {
  assert.deepEqual(readCorrections(store), { items: [], skipped: 0 });
}));

/** Adopted temp git repo; runs the CLI in it. */
function withRepo(fn) {
  const repo = makeRepo();
  commit(repo, { 'trust.config.json': '{}\n', 'package.json': '{}\n' });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-home-')));
  const run = (args, cwd = repo) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, TRUST_KIT_HOME: home } });
  try { return fn({ repo, run, store: { dir: path.join(repo, '.trust') } }); } finally {
    for (const d of [repo, home]) fs.rmSync(d, { recursive: true, force: true });
  }
}

test('CLI corrections add writes a confirmed entry', () => withRepo(({ run, store }) => {
  const r = run(['corrections', 'add', '--lesson', 'frontend-regression', '--files', 'public/a.css, public/b.html', '--symptom', '溢出']);
  assert.equal(r.status, 0, r.stderr);
  const [entry] = lines(store);
  assert.equal(entry.status, 'confirmed');
  assert.equal(entry.lesson, 'frontend-regression');
  assert.equal(entry.sessionId, 'manual');
  assert.deepEqual(entry.files, ['public/a.css', 'public/b.html']);
  assert.equal(entry.symptom, '溢出');
  assert.equal(r.stdout.trim(), entry.id);
  const n = run(['corrections', 'add', '--lesson', 'none', '--session', 'abc']);
  assert.equal(n.status, 0, n.stderr);
  assert.equal(lines(store)[1].lesson, null);
  assert.equal(lines(store)[1].sessionId, 'abc');
  const bad = run(['corrections', 'add', '--lesson', 'no-such-lesson']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no-such-lesson/);
  assert.equal(lines(store).length, 2);
}));

test('CLI corrections label confirms or dismisses', () => withRepo(({ run, store }) => {
  const id = run(['corrections', 'add', '--lesson', 'none']).stdout.trim();
  assert.equal(run(['corrections', 'label', id, 'stale-main', '--symptom', '沒拉']).status, 0);
  assert.deepEqual(lines(store)[1], { v: 1, ref: id, status: 'confirmed', lesson: 'stale-main', symptom: '沒拉' });
  assert.equal(run(['corrections', 'label', id, 'none', '--dismiss']).status, 0);
  assert.deepEqual(lines(store)[2], { v: 1, ref: id, status: 'dismissed', lesson: null, symptom: null });
}));

test('label unknown id exits 1 with the id in the message', () => withRepo(({ run, store }) => {
  const r = run(['corrections', 'label', 'c-20990101-abcd', 'none']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /c-20990101-abcd/);
  assert.equal(fs.existsSync(file(store)), false);
}));

test('CLI corrections outside a git repo exits 1', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-nogit-')));
  try {
    const r = spawnSync(process.execPath, [bin, 'corrections', 'add', '--lesson', 'none'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /git/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
