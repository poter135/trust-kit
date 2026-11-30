import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLesson, LessonError } from '../../src/lessons/schema.mjs';
import { loadLibrary, LIBRARY_DIR } from '../../src/lessons/library.mjs';

// Spec §6 example, verbatim.
const VALID = String.raw`
{
  "version": 1,
  "id": "frontend-regression",
  "title": "前端改壞",
  "when": "改到畫面、樣式、文案排版、元件時",
  "triggers": {
    "paths": {
      "flutter": ["lib/**/*.dart", "!lib/**/*.g.dart", "!lib/**/*.freezed.dart", "!lib/l10n/generated/**"],
      "web": ["**/*.css", "**/*.scss", "**/*.html", "**/*.jsx", "**/*.tsx", "**/*.vue", "**/*.svelte", "public/**"]
    },
    "correctionWords": ["改壞", "又壞", "跑版", "壞掉", "跟之前不一樣", "不像", "溢出", "看不到", "按不到"]
  },
  "symptoms": [
    "新畫面不沿用既有 token／元件，風格跟其他頁不一樣",
    "某語系、大字級或窄螢幕溢出或折行",
    "原本好的畫面被後來的改動弄壞",
    "宣稱完成但沒實際打開畫面看過"
  ],
  "remedies": [
    { "id": "screenshot-receipt", "strength": "structure", "supervision": "machine", "defaultMode": "warn",
      "condition": "push 或部署前，.trust/receipts/<HEAD 完整 sha>.json 存在；專案每個語系至少 1 張截圖，檔案存在且 sha256 相符；commit 欄位等於 HEAD。任一缺少即不通過。",
      "setup": "接在 pre-push 與部署腳本前；格式參考 trust-kit screens collect" },
    { "id": "style-token-ratchet", "strength": "machine", "supervision": "machine", "defaultMode": "warn",
      "condition": "改動檔中寫死的色碼（hex、Color(0x…)）與字面字型的數量，每檔不得超過基準檔；基準只能往下修。",
      "setup": "首次執行以專案現況產生基準檔" },
    { "id": "layout-matrix", "strength": "machine", "supervision": "machine", "defaultMode": "off",
      "condition": "列為關鍵的頁面 × 專案所有語系 × 字級 1.3 與 2.0 倍 × 寬 320px，任一組合出現溢出（Flutter RenderFlex overflow／網頁 scrollWidth > clientWidth）即失敗。",
      "setup": "需列出關鍵頁面與長字串樣本" },
    { "id": "snapshot-compare", "strength": "machine", "supervision": "human", "defaultMode": "off",
      "condition": "關鍵頁面截圖在固定環境（固定字型、裝置尺寸、OS 映像）與基準圖比對，像素差 > 0 即失敗；更新基準圖必須在項目檔寫理由並經使用者核准。",
      "setup": "需固定渲染環境；不得在不同 OS 間比對" },
    { "id": "design-reference", "strength": "prose", "supervision": "reviewer", "defaultMode": "warn",
      "condition": "新增頁面或元件檔時，收據的 designReference 欄位寫明對照的既有頁面或設計規範段落；空白即警告。",
      "setup": "reviewer 對照截圖與該頁面" }
  ],
  "escalation": { "windowDays": 30, "threshold": 2,
    "suggest": [
      { "remedy": "screenshot-receipt", "to": "enforce" },
      { "remedy": "layout-matrix", "to": "warn", "ifSymptom": "溢出" },
      { "remedy": "snapshot-compare", "to": "warn", "ifSymptom": "原本好的畫面被弄壞" }
    ] }
}
`;

/** VALID with `edit` applied to a parsed copy, re-serialized. */
const variant = (edit) => { const o = JSON.parse(VALID); edit(o); return JSON.stringify(o); };
const rejects = (text, field) => assert.throws(() => parseLesson(text, 'x.json'), (e) => {
  assert.ok(e instanceof LessonError, `expected LessonError, got ${e}`);
  assert.equal(e.field, field, e.message);
  assert.match(e.message, new RegExp(`^x\\.json: ${field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .+\\. Fix: .+`));
  return true;
});

test('parses the spec example', () => {
  const l = parseLesson(VALID, 'frontend-regression.json');
  assert.deepEqual(l.remedies.map((r) => r.id),
    ['screenshot-receipt', 'style-token-ratchet', 'layout-matrix', 'snapshot-compare', 'design-reference']);
  assert.equal(l.escalation.windowDays, 30);
  assert.equal(l.escalation.threshold, 2);
  assert.equal(l.version, 1);
  assert.equal(l.id, 'frontend-regression');
  assert.deepEqual(l.triggers.paths.flutter[1], '!lib/**/*.g.dart');
  assert.equal(l.triggers.correctionWords.length, 9);
  assert.equal(l.escalation.suggest[1].ifSymptom, '溢出');
});

test('rejects empty remedy condition with field path', () => {
  rejects(variant((o) => { o.remedies[0].condition = ''; }), 'remedies[0].condition');
  rejects(variant((o) => { o.remedies[0].condition = '   '; }), 'remedies[0].condition');
});

test('requires at least one trigger kind', () => {
  rejects(variant((o) => { o.triggers = { correctionWords: ['x'] }; }), 'triggers');
  rejects(variant((o) => { o.triggers = { sessionStart: false, correctionWords: ['x'] }; }), 'triggers');
  const l = parseLesson(variant((o) => { o.triggers = { sessionStart: true, commands: ['^git push'], correctionWords: [] }; }), 'x.json');
  assert.equal(l.triggers.sessionStart, true);
  assert.deepEqual(l.triggers.commands, ['^git push']);
  assert.equal(l.triggers.paths, undefined);
});

test('rejects an invalid commands regex', () => {
  rejects(variant((o) => { o.triggers.commands = ['('] ; }), 'triggers.commands[0]');
});

test('rejects unknown supervision / defaultMode / strength', () => {
  rejects(variant((o) => { o.remedies[1].supervision = 'robot'; }), 'remedies[1].supervision');
  rejects(variant((o) => { o.remedies[2].defaultMode = 'block'; }), 'remedies[2].defaultMode');
  rejects(variant((o) => { o.remedies[3].strength = 'magic'; }), 'remedies[3].strength');
});

test('rejects duplicate remedy ids', () => {
  rejects(variant((o) => { o.remedies[4].id = 'screenshot-receipt'; }), 'remedies[4].id');
});

test('escalation.suggest refers to unknown remedy', () => {
  rejects(variant((o) => { o.escalation.suggest[2].remedy = 'nope'; }), 'escalation.suggest[2].remedy');
  rejects(variant((o) => { o.escalation.suggest[0].to = 'off'; }), 'escalation.suggest[0].to');
});

test('escalation defaults to 30/2 when omitted', () => {
  const l = parseLesson(variant((o) => { delete o.escalation; }), 'x.json');
  assert.deepEqual(l.escalation, { windowDays: 30, threshold: 2, suggest: [] });
  const partial = parseLesson(variant((o) => { o.escalation = { threshold: 3 }; }), 'x.json');
  assert.deepEqual(partial.escalation, { windowDays: 30, threshold: 3, suggest: [] });
  rejects(variant((o) => { o.escalation.windowDays = 0; }), 'escalation.windowDays');
});

test('rejects invalid JSON, wrong version and missing required fields', () => {
  rejects('{', '(root)');
  rejects(variant((o) => { o.version = 2; }), 'version');
  rejects(variant((o) => { delete o.title; }), 'title');
  rejects(variant((o) => { o.remedies = []; }), 'remedies');
  rejects(variant((o) => { o.triggers.paths.web = 'public/**'; }), 'triggers.paths.web');
});

/** Temp dir holding the given files. */
function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-lessons-'));
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  return dir;
}

test('loadLibrary reads *.json sorted by id; missing dir is empty', () => {
  const dir = tree({
    'b.json': variant((o) => { o.id = 'zeta'; }),
    'a.json': variant((o) => { o.id = 'alpha'; }),
    'notes.txt': 'ignored',
  });
  try {
    assert.deepEqual(loadLibrary(dir).map((l) => l.id), ['alpha', 'zeta']);
    assert.deepEqual(loadLibrary(path.join(dir, 'missing')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadLibrary rejects duplicate lesson ids across files', () => {
  const dir = tree({ 'one.json': VALID, 'two.json': VALID });
  try {
    assert.throws(() => loadLibrary(dir), (e) => {
      assert.ok(e instanceof LessonError, String(e));
      assert.equal(e.field, 'id');
      assert.match(e.message, /two\.json: id: duplicate lesson id "frontend-regression".*one\.json/);
      return true;
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LIBRARY_DIR is <trust-kit root>/lessons', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  assert.equal(LIBRARY_DIR, path.join(root, 'lessons'));
  assert.ok(path.isAbsolute(LIBRARY_DIR));
});
