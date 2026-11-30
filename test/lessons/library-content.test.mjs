import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadLibrary, LIBRARY_DIR } from '../../src/lessons/library.mjs';

const OUTCOME_WORDS = ['即', '不通過', '失敗', '警告'];

test('library has the four lessons', () => {
  const ids = loadLibrary(LIBRARY_DIR).map((l) => l.id);
  assert.deepEqual(new Set(ids), new Set(['frontend-regression', 'stale-facts', 'stale-main', 'unverified-done']));
});

test('every remedy condition mentions a pass/fail outcome', () => {
  const lessons = loadLibrary(LIBRARY_DIR);
  assert.ok(lessons.length > 0, 'library is empty');
  for (const l of lessons) {
    for (const r of l.remedies) {
      assert.ok(OUTCOME_WORDS.some((w) => r.condition.includes(w)), `${l.id}/${r.id}: condition has no pass/fail outcome`);
    }
  }
});

test('frontend-regression matches spec', () => {
  const l = loadLibrary(LIBRARY_DIR).find((x) => x.id === 'frontend-regression');
  assert.ok(l, 'frontend-regression missing');
  assert.deepEqual(l.remedies.map((r) => [r.id, r.defaultMode]), [
    ['screenshot-receipt', 'warn'], ['style-token-ratchet', 'warn'], ['layout-matrix', 'off'],
    ['snapshot-compare', 'off'], ['design-reference', 'warn'],
  ]);
});

test('drafted lessons carry the required triggers and remedies', () => {
  const by = Object.fromEntries(loadLibrary(LIBRARY_DIR).map((l) => [l.id, l]));
  const remedy = (id, rid) => by[id]?.remedies.find((r) => r.id === rid);
  const u = by['unverified-done'];
  assert.ok(u, 'unverified-done missing');
  assert.ok(u.triggers.commands?.includes('^git push\\b'));
  assert.deepEqual([remedy('unverified-done', 'evidence-receipt')?.strength, remedy('unverified-done', 'evidence-receipt')?.supervision,
    remedy('unverified-done', 'evidence-receipt')?.defaultMode], ['structure', 'machine', 'warn']);
  assert.deepEqual([remedy('unverified-done', 'valid-red')?.strength, remedy('unverified-done', 'valid-red')?.supervision,
    remedy('unverified-done', 'valid-red')?.defaultMode], ['machine', 'machine', 'warn']);
  const m = by['stale-main'];
  assert.ok(m, 'stale-main missing');
  assert.equal(m.triggers.sessionStart, true);
  for (const re of ['^git push\\b', '^gh pr merge\\b']) assert.ok(m.triggers.commands?.includes(re), re);
  assert.ok(remedy('stale-main', 'behind-warning') && remedy('stale-main', 'merged-check'));
  const f = by['stale-facts'];
  assert.ok(f, 'stale-facts missing');
  assert.deepEqual(f.triggers.paths?.web, ['docs/**', '**/*.md']);
  assert.deepEqual(f.triggers.paths?.flutter, ['docs/**', '**/*.md']);
  assert.ok(remedy('stale-facts', 'figure-source') && remedy('stale-facts', 'retired-source-hint'));
  const cjk = /[一-鿿]/;
  for (const l of Object.values(by)) {
    assert.ok(l.triggers.correctionWords.some((w) => cjk.test(w)), `${l.id}: no Chinese correction word`);
    assert.ok(l.triggers.correctionWords.some((w) => /^[\x20-\x7e]+$/.test(w)), `${l.id}: no English correction word`);
  }
});

// Task 6 applies command regexes per segment (split on && || ; | newline, leading VAR= stripped).
test('unverified-done command triggers fire on deploy/upload/publish actions, not on read-only commands', () => {
  const u = loadLibrary(LIBRARY_DIR).find((x) => x.id === 'unverified-done');
  assert.ok(u, 'unverified-done missing');
  const res = u.triggers.commands.map((s) => new RegExp(s));
  const hits = (cmd) => res.some((re) => re.test(cmd));
  for (const cmd of ['firebase deploy --only x', 'npm publish', './scripts/deploy.sh', 'vercel deploy', 'npm run deploy', 'git push origin main']) {
    assert.ok(hits(cmd), `should match: ${cmd}`);
  }
  for (const cmd of ['grep -rn deploy docs/', 'cat docs/deploy.md', 'ls upload/', 'git log --grep deploy', 'rg publish']) {
    assert.ok(!hits(cmd), `should not match: ${cmd}`);
  }
});
