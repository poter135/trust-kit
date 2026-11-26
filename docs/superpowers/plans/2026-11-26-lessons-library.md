# 經驗庫（Lessons Library）Implementation Plan


> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 讓 trust-kit 帶一份「容易犯的錯＋改善方法」經驗庫，以 Claude Code plugin 在任何專案自動提醒、記錄糾正、達門檻時建議調嚴，並能匯出新條目回流；找出新一類錯交給 pstack `/correct`（只出報告），trust-kit 以候選檔接收。

**Architecture:** 經驗庫是資料（`lessons/*.json`），邏輯在 `src/lessons/`（解析、專案設定、儲存位置、比對、糾正紀錄、統計），CLI 子指令 `lessons`／`corrections`／`init` 接在 `bin/trust-kit.mjs`。trust-kit repo 根目錄本身就是 Claude Code plugin（`.claude-plugin/`、`hooks/hooks.json`、`skills/`），hook 腳本 `hooks/lessons-hook.mjs` 呼叫同一批模組；picomatch 改為 vendored，git tag 安裝即可運作。

**Tech Stack:** Node ≥ 22 純 ESM `.mjs`＋JSDoc、`node:test`、vendored picomatch 4.x、Claude Code hooks（stdin JSON → stdout `hookSpecificOutput.additionalContext`）。

**Spec:** `docs/superpowers/specs/2026-11-26-lessons-library-design.md`（執行前兩份都要讀）

## Global Constraints

- Node ≥ 22、純 `.mjs`＋JSDoc、免 build、測試用 `node:test`；`npm test` 全過才能 commit。
- `src/` 與 `lessons/` 不得出現 `test/boundaries.test.mjs` 的 `BANNED` 字串（專案名稱、專案路徑）。
- **有效紅燈要是行為失敗**：新模組先建立檔案、匯出正確簽名、函式體 `throw new Error('not implemented')`，再寫測試；不得讓紅燈是 `ERR_MODULE_NOT_FOUND`。CLI 行為用 `spawnSync(process.execPath, [bin, …])` 測。
- hook 永不阻擋工具：任何錯誤都 exit 0、不輸出 JSON，只在 stderr 印一行 `trust-kit lessons: <message>`。
- 未採用 trust-kit 的 repo（根目錄沒有 `trust.config.json` 也沒有 `.trust/`）裡不得寫任何檔；改寫 `~/.trust-kit/repos/<sha256(repo 根目錄絕對路徑) 前 16 碼>/`（測試以環境變數 `TRUST_KIT_HOME` 覆寫 `~/.trust-kit`）。
- `recordQuote` 預設 `false`；開啟時摘要 ≤ 40 字元，寫入前遮蔽憑證樣式字串。
- 門檻常數：`windowDays` 預設 30、`threshold` 預設 2、放寬觀察期 90 天（條目可覆寫前兩者）。
- 每個 session、每個條目、每種觸發種類（edit／command／sessionStart）最多提醒一次（spec §8.1，Ruling 5）。
- trust-kit 是公開 repo：**push、開 PR、打 tag 前取得使用者同意**。
- trust-kit 不依賴 pstack 也要完整運作；不 vendored pstack，不推薦 `michael-denyer/pstack-claude`。
- 版本升為 `0.6.0`。

## Review Focus

1. hook 收到壞的 stdin（非 JSON、缺 `session_id`、缺 `tool_input`）→ exit 0、無 stdout，工具照常執行。（Task 9）
2. 被編輯的檔案在 repo 外，或在另一個 repo → 不提醒、不記錄、不寫檔。（Task 9）
3. `corrections.jsonl` 有半行或壞行（兩個 session 同時寫、手動編輯）→ 讀取時略過壞行並計數，不崩潰。（Task 7）
4. `.trust/lessons.json` 是壞 JSON → hook 仍用預設值提醒，並在提醒尾端加一行設定錯誤；`lessons verify` 以欄位路徑失敗。（Task 3、Task 9）
5. 路徑含中文與空白（例如 `主動邀約 contact/x.html`）→ 比對用 repo 相對 POSIX 路徑，結果正確。（Task 6）

---

### Task 1: picomatch 改為 vendored

**Files:**
- Create: `vendor/picomatch/`（從 `node_modules/picomatch` 複製 `index.js`、`posix.js`、`lib/`、`LICENSE`、`package.json`；版本照 `package-lock.json`）
- Modify: `src/item-gate.mjs:5`、`src/protected.mjs:4`、`src/redgreen/changed-tests.mjs:2`（改為相對路徑 import `vendor/picomatch/index.js`）
- Modify: `package.json`（移除 `dependencies.picomatch`；保留 `package-lock.json` 一致）、`trust.config.json` runner `setup` 可保留
- Test: `test/boundaries.test.mjs`

**Interfaces:**
- Produces: `import picomatch from '<rel>/vendor/picomatch/index.js'`，後續任務一律用此路徑。

- [ ] **Step 1: 寫失敗測試** `test('src imports no bare npm packages', …)`：掃 `src/**/*.mjs` 與 `bin/*.mjs`、`hooks/*.mjs` 的 import specifier，非 `node:` 開頭且非 `.` 開頭即列為違規；`assert.deepEqual(violations, [])`。
- [ ] **Step 2: 跑** `node --test test/boundaries.test.mjs` → FAIL，列出三個 `picomatch`。
- [ ] **Step 3: 複製 vendor、改三處 import、移除 dependency。**
- [ ] **Step 4: 跑** `rm -rf node_modules && npm test` → 全 PASS（證明不依賴 node_modules）。
- [ ] **Step 5: Commit** `chore: vendor picomatch so the repo runs from a git tag without npm install`

### Task 2: 經驗庫條目格式與載入

**Files:**
- Create: `src/lessons/schema.mjs`、`src/lessons/library.mjs`
- Test: `test/lessons/schema.test.mjs`

**Interfaces:**
- Produces:
  - `class LessonError extends Error { field: string }`，訊息格式同 `RulesError`：`<label>: <field>: <problem>. Fix: <fix>`
  - `parseLesson(text: string, label: string): Lesson`
  - `type Lesson = { version: 1, id, title, when, triggers: { paths?: Record<string,string[]>, commands?: string[], sessionStart?: boolean, correctionWords: string[] }, symptoms: string[], remedies: Remedy[], escalation: { windowDays: number, threshold: number, suggest: {remedy, to: 'warn'|'enforce', ifSymptom?: string}[] } }`
  - `type Remedy = { id, strength: LAYERS[number], supervision: 'machine'|'reviewer'|'human', defaultMode: 'off'|'warn'|'enforce', condition: string, setup: string }`
  - `loadLibrary(dir: string): Lesson[]`（讀 `<dir>/*.json`，依 id 排序；id 重複丟 `LessonError`；目錄不存在回 `[]`）
  - `LIBRARY_DIR`：trust-kit 根目錄下 `lessons/` 的絕對路徑（由 `import.meta.url` 推得）

- [ ] **Step 1: 建 stub**（兩檔，匯出上述名稱，函式丟 `not implemented`）。
- [ ] **Step 2: 寫失敗測試**（以 spec §6 的 frontend-regression JSON 為 fixture `VALID`）：
  - `parses the spec example`：`parseLesson(VALID).remedies.map(r=>r.id)` 等於五個 id；`escalation.windowDays === 30`。
  - `rejects empty remedy condition with field path`：`assert.throws(…, { field: 'remedies[0].condition' })`。
  - `requires at least one trigger kind`：triggers 只有 `correctionWords` → `field: 'triggers'`。
  - `rejects an invalid commands regex`：`commands: ['(']` → `field: 'triggers.commands[0]'`。
  - `rejects unknown supervision / defaultMode / strength`（各一斷言）。
  - `rejects duplicate remedy ids`、`escalation.suggest refers to unknown remedy`。
  - `escalation defaults to 30/2 when omitted`。
  - `loadLibrary rejects duplicate lesson ids across files`。
- [ ] **Step 3: 跑** `node --test test/lessons/schema.test.mjs` → FAIL（not implemented）。
- [ ] **Step 4: 實作。** `strength` 用 `src/rules.mjs` 的 `LAYERS`。
- [ ] **Step 5: 跑** → PASS；`npm test` 全過。
- [ ] **Step 6: Commit** `feat(lessons): lesson schema and library loader`

### Task 3: 專案設定 `.trust/lessons.json` 與 `lessons verify`

**Files:**
- Create: `src/lessons/settings.mjs`
- Modify: `src/config.mjs:10`（`ALWAYS_PROTECTED` 加 `.trust/lessons.json`）、`bin/trust-kit.mjs`（子指令 `lessons`，第一個 positional 為動作；本任務只做 `verify`）
- Test: `test/lessons/settings.test.mjs`

**Interfaces:**
- Consumes: `Lesson`、`loadLibrary`、`LIBRARY_DIR`（Task 2）；`loadRules`（`src/rules.mjs`）
- Produces:
  - `type LessonSettings = { version: 1, stack: ('flutter'|'web')[], paths: Record<lessonId, Record<stack,string[]>>, remedies: Record<lessonId, Record<remedyId, { mode: 'off'|'warn'|'enforce', rule?: string }>>, disabled: string[], dismissed: Record<lessonId, 'YYYY-MM-DD'>, recordQuote: boolean, local: string[], error?: string }`
  - `loadLessonSettings(repoRoot: string): LessonSettings`：檔案不存在 → 預設值（`stack` 偵測：有 `pubspec.yaml` 加 `flutter`；有 `package.json` 或任一 `*.html` 在根目錄或 `public/` 加 `web`；`recordQuote: false`；`local: ['.trust/lessons/*.json']`）。壞 JSON → 回預設值並設 `error` 字串（不丟例外）。
  - `parseLessonSettings(text, label): LessonSettings`（丟 `LessonError`）
  - `activeLessons({ repoRoot, settings }): Lesson[]`：經驗庫＋`local` 符合的專案條目（專案條目 id 與經驗庫重複時以專案為準），扣掉 `disabled`。
  - `remedyState(settings, lessonId, remedyId): { mode, rule?, configured: boolean }`
  - `verifyLessonSettings({ repoRoot }): string[]`（問題清單，空＝通過）
  - CLI：`trust-kit lessons verify` 無問題 exit 0，否則逐行印問題 exit 1。

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**（temp repo，沿用 `test/rules.test.mjs` 的 `tree()` 寫法）：
  - `defaults when no settings file`：有 `pubspec.yaml` → `stack` 含 `flutter`；`recordQuote === false`。
  - `invalid JSON falls back to defaults with error`：`settings.error` 含 `lessons.json`。
  - `verify: enforce without rule is a problem`：問題字串含 `frontend-regression.screenshot-receipt` 與 `rule`。
  - `verify: rule must exist and be enforced in .trust/rules.json`：rule 指向 `status: 'prose'` → 問題含 rule id 與 `enforced`。
  - `verify: unknown lesson or remedy id`。
  - `verify: passes with matching enforced rule`（CLI spawn，exit 0）。
  - `local lesson overrides library lesson with same id`、`disabled lessons are excluded`。
  - `.trust/lessons.json is always protected`：`ALWAYS_PROTECTED.includes('.trust/lessons.json')`。
- [ ] **Step 3: 跑** → FAIL。
- [ ] **Step 4: 實作。**
- [ ] **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): project settings and lessons verify`

### Task 4: 第一版經驗庫四條

**Files:**
- Create: `lessons/frontend-regression.json`（照 spec §6 原文）、`lessons/unverified-done.json`、`lessons/stale-main.json`、`lessons/stale-facts.json`
- Modify: `test/boundaries.test.mjs`（`findViolations` 也掃 `lessons/`）
- Test: `test/lessons/library-content.test.mjs`

**Interfaces:**
- Consumes: `loadLibrary`、`LIBRARY_DIR`（Task 2）

另外三條由實作者依 spec §6 表格與重複錯誤報告第 1、3、2 類起草（報告路徑見 spec §6），要求：
- `unverified-done`：`triggers.commands` 至少含 `^git push\\b`、`\\bdeploy\\b`、`\\bupload\\b`；remedies 至少 `evidence-receipt`（structure／machine／warn）與 `valid-red`（machine／machine／warn）。
- `stale-main`：`sessionStart: true`，`commands` 含 `^git push\\b`、`^gh pr merge\\b`；remedies 至少 `behind-warning`、`merged-check`。
- `stale-facts`：`paths.web` 與 `paths.flutter` 皆為 `["docs/**", "**/*.md"]`；remedies 至少 `figure-source`、`retired-source-hint`。
- 每條 `correctionWords` 含中英文（例：`沒測`／`not tested`、`沒同步`／`not merged`、`過時`／`outdated`）。

- [ ] **Step 1: 寫失敗測試**：`library has the four lessons`（id 集合相等）；`every remedy condition mentions a pass/fail outcome`（`condition` 含「即」「不通過」「失敗」「警告」其一）；`frontend-regression matches spec`（五個 remedy id 與 defaultMode：receipt warn、ratchet warn、layout off、snapshot off、design warn）。
- [ ] **Step 2: 跑** → FAIL（目錄不存在 → `loadLibrary` 回空陣列，斷言失敗）。`loadLibrary` 對不存在的目錄回 `[]`，若 Task 2 未如此實作就在此補上。
- [ ] **Step 3: 寫四個 JSON；boundaries 掃 `lessons/`。**
- [ ] **Step 4: 跑** → PASS；`npm test`。
- [ ] **Step 5: Commit** `feat(lessons): first library — frontend-regression, unverified-done, stale-main, stale-facts`

### Task 5: 儲存位置與 session 狀態

**Files:**
- Create: `src/lessons/store.mjs`
- Test: `test/lessons/store.test.mjs`

**Interfaces:**
- Produces:
  - `resolveStore(cwd: string): { repoRoot: string, adopted: boolean, dir: string } | null`：不在 git repo → `null`；adopted → `dir = <repoRoot>/.trust`；否則 `dir = <TRUST_KIT_HOME ?? ~/.trust-kit>/repos/<sha16>`。用同步 `git rev-parse --show-toplevel`（`execFileSync`，hook 需同步且快）。
  - `type SessionState = { reminded: string[], touched: string[], commands: string[], wrote: boolean }`
  - `readSession(store, sessionId): SessionState`、`writeSession(store, sessionId, state): void`（檔案 `<dir>/.session/<sessionId>.json`；sessionId 只允許 `[A-Za-z0-9_-]`，其他字元丟錯）
  - `ensureGitignore(store): void`：adopted 時確保 `<repoRoot>/.gitignore` 有 `.trust/.session/` 一行；非 adopted 不動。

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**：
  - `adopted repo stores under .trust`（有 `trust.config.json`）。
  - `non-adopted repo writes nothing inside the repo`：`writeSession` 後 `git status --porcelain` 為空，檔案在 `TRUST_KIT_HOME/repos/<16 hex>/.session/`。
  - `outside git returns null`。
  - `ensureGitignore appends once`（呼叫兩次只一行；既有內容保留）。
  - `rejects session id with path separators`。
- [ ] **Step 3: 跑** → FAIL。 **Step 4: 實作。** **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): store location and session state`

### Task 6: 觸發比對與提醒文字

**Files:**
- Create: `src/lessons/match.mjs`
- Test: `test/lessons/match.test.mjs`

**Interfaces:**
- Consumes: `Lesson`、`LessonSettings`、`remedyState`（Task 2、3）
- Produces:
  - `type TriggerEvent = { kind: 'edit', relPath: string } | { kind: 'command', command: string } | { kind: 'sessionStart' }`
  - `triggeredLessons({ lessons, settings, event }): Lesson[]`：`edit` 用 `paths[stack]` 合併 `settings.paths` 覆寫，`!` 開頭為排除，picomatch `{ dot: true }`；`command` 先用 `splitCommand(command): string[]` 切段（依 `&&`、`||`、`;`、`|`、換行；每段 trim、去掉開頭 `NAME=value` 指派、`git -C <path>` 正規化為 `git`；`cd` 段保留但通常不會匹配），任一段符合任一 `commands` 正規表示式即觸發；`sessionStart` 看 `triggers.sessionStart`。
  - `reminderText({ lesson, settings, recentCount, settingsError? }): string`：格式照 spec §8.1（第一行 `[trust-kit 經驗庫] <title>（<id>）`；列 symptoms；每個 remedy 一行 `<id> <mode 或「未設定（建議 <defaultMode>）」>（<rule>）`；「交付前你要做到」列 mode 為 warn/enforce 的 condition，以及 supervision 為 reviewer/human 的 remedy；最後 `近 <windowDays> 天此類糾正：<n> 次`；`settingsError` 存在時再加一行）。
  - `toRelPosix(repoRoot, absPath): string | null`（repo 外回 `null`）

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**（用 Task 4 的真經驗庫）：
  - `edit of a tsx file triggers frontend-regression under web stack`。
  - `generated dart file is excluded`：`lib/a.g.dart` 不觸發。
  - `settings.paths override adds a project path`。
  - `git push triggers unverified-done and stale-main`；`git status` 不觸發。
  - `compound commands are split`：`cd /repo && git push` 與 `FOO=1 git -C /repo push origin x` 觸發 unverified-done；`grep -rn deploy docs/` 與 `cat docs/deploy.md` 不觸發。
  - `splitCommand` 單元測試：`a && b; c | d` → 四段。
  - `sessionStart triggers stale-main only`。
  - `path with CJK and spaces matches`：`public/主動邀約 x/頁.html` 觸發（Review Focus 5）。
  - `toRelPosix returns null outside repo`。
  - `reminder lists enforce condition and unset defaults`：enforce 的 screenshot-receipt condition 全文出現；layout-matrix 顯示 `未設定（建議 off）`；含 `近 30 天此類糾正：1 次`。
- [ ] **Step 3: 跑** → FAIL。 **Step 4: 實作。** **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): trigger matching and reminder text`

### Task 7: 糾正紀錄與 `corrections` 子指令

**Files:**
- Create: `src/lessons/corrections.mjs`
- Modify: `bin/trust-kit.mjs`（子指令 `corrections add|label`）
- Test: `test/lessons/corrections.test.mjs`

**Interfaces:**
- Consumes: `resolveStore`、`SessionState`（Task 5）；`triggeredLessons`（Task 6，用來判斷 `state.touched` 的檔是否符合條目路徑）
- Produces:
  - `type Correction = { v: 1, id: string, at: string, sessionId: string, lesson: string|null, status: 'unconfirmed'|'confirmed'|'dismissed', files: string[], symptom: string|null, quote?: string }`；id 格式 `c-YYYYMMDD-<4 hex>`；`at` 為含時區的 ISO 字串。
  - `detectCorrection({ prompt, lessons, settings, state }): { lessons: string[], unmatched: boolean }`：某條目 `correctionWords` 任一出現在 prompt（不分大小寫）**且**該條目本 session 已觸發（`paths` 條目看 `state.touched` 是否有符合的檔；`commands` 條目看 `state.commands`；`sessionStart` 條目看 `state.wrote`）→ 列入；有字出現但沒有任何條目成立 → `unmatched: true`。
  - `appendCorrection(store, partial, { recordQuote: boolean, prompt?: string }): Correction`（`fs.appendFileSync` 單次寫一整行；`recordQuote` 為 false 時不寫 `quote`，true 時由 `prompt`；`redactSecrets` 後截到 40 字元）
  - `labelCorrection(store, id, { lesson, status, symptom? }): void`（追加 `{"v":1,"ref":id,"status":…,"lesson":…,"symptom":…}`；id 不存在丟錯）
  - `readCorrections(store): { items: Correction[], skipped: number }`（合併 ref 列；壞行計入 `skipped`）
  - `redactSecrets(s: string): string`（`sk-…`、`AIza…`、`ghp_…`、`xox…`、連續 ≥ 32 個 base64 字元 → `[redacted]`）
  - CLI：`trust-kit corrections add --lesson <id|none> --files a,b [--symptom <s>] [--session <id>]`（直接 confirmed）；`trust-kit corrections label <id> <lesson|none> [--symptom <s>] [--dismiss]`。

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**：
  - `keyword plus touched frontend file records frontend-regression`。
  - `keyword without touched file does not record that lesson; marks unmatched`（spec §9 第 4 條）。
  - `quote omitted when recordQuote false; redacted and ≤40 chars when true`。
  - `label appends a ref line and readCorrections folds it to confirmed`。
  - `readCorrections skips a half-written line and counts it`（Review Focus 3）。
  - `CLI corrections add writes a confirmed entry`（spawn，exit 0，檔案多一行）。
  - `label unknown id exits 1 with the id in the message`。
- [ ] **Step 3: 跑** → FAIL。 **Step 4: 實作。** **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): corrections log, detection and CLI`

### Task 8: 統計、調嚴建議、`lessons status|set|dismiss|check`

**Files:**
- Create: `src/lessons/status.mjs`
- Modify: `src/lessons/settings.mjs`（寫回 `setRemedyMode`、`dismissLesson`）、`bin/trust-kit.mjs`
- Test: `test/lessons/status.test.mjs`

**Interfaces:**
- Consumes: `activeLessons`、`remedyState`、`loadLessonSettings`（Task 3）；`readCorrections`（Task 7）；`readSession`、`triggeredLessons`（Task 5、6）
- Produces:
  - `lessonStatus({ lessons, settings, corrections, now: Date }): LessonStatus[]`
  - `type LessonStatus = { id, title, confirmedInWindow: number, recentError: boolean, guardian: 'machine'|'reviewer'|'human'|'none', suggestions: { remedy, to }[], relaxable: boolean }`
  - `unclassifiedCount(corrections): number`：status confirmed 且 lesson 為 null 的筆數（不限窗口）；`lessons status` 在 ≥ 2 時多印一行 spec §8.7 退路文字（「有 N 筆未歸類糾正。可安裝 pstack 的 correct 分析（見 trust-kit README），或請 Claude 依紀錄手動起草候選檔」）。
    - `confirmedInWindow`：status confirmed 且 `at` 在 `now - windowDays` 內。
    - `recentError`：`confirmedInWindow > 0`。
    - `guardian`：有 human 且 mode≠off → `human`；否則有 machine 且 mode=enforce → `machine`；否則有 reviewer 且 mode≠off → `reviewer`；否則 `none`。
    - `suggestions`：`confirmedInWindow >= threshold` 時取 `escalation.suggest` 中目前 mode 低於 `to`（off < warn < enforce）者；有 `ifSymptom` 的只在窗口內有 confirmed 紀錄 `symptom` 包含該字串時列入；`dismissed[id]` 日期 ≥ 今天時清空。
    - `relaxable`：90 天內無 confirmed 且至少一個 remedy mode≠off。
  - `setRemedyMode(repoRoot, lessonId, remedyId, mode, rule?)`、`dismissLesson(repoRoot, lessonId, until: 'YYYY-MM-DD')`：寫 `.trust/lessons.json`（不存在時建立，保留其他欄位、2 空白縮排）。
  - CLI：`lessons status [--json]`（文字版每條一行＋建議；`--json` 印陣列）；`lessons set <lesson> <remedy> --mode <m> [--rule <id>]`（寫入後跑 `verifyLessonSettings`，有問題印出並 exit 1，但檔案已寫入）；`lessons dismiss <lesson> --until <date>`；`lessons check --session <id>`（列本 session 觸發的條目與其 warn/enforce 方法、待處理建議；永遠 exit 0）。

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**（`now` 固定 `2026-12-01T00:00:00+08:00`）：
  - `two confirmed in 30 days suggest receipt enforce`；`one confirmed suggests nothing`；`unconfirmed does not count`。
  - `ifSymptom: layout-matrix only when a symptom mentions 溢出`。
  - `dismissed until future clears suggestions`。
  - `no confirmed in 90 days with an active remedy is relaxable`。
  - `guardian is machine when an enforce machine remedy exists`、`none when all off`。
  - `lessons set writes the file and verify failure exits 1`（未登錄 rule）。
  - `lessons check lists lessons touched this session`（spawn，先寫 session 狀態）。
  - `two unclassified confirmed corrections print the mining hint`；`one prints nothing`。
- [ ] **Step 3: 跑** → FAIL。 **Step 4: 實作。** **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): status, escalation suggestions and lessons CLI`

### Task 9: Claude Code hook

**Files:**
- Create: `hooks/lessons-hook.mjs`、`hooks/hooks.json`
- Test: `test/lessons/hook.test.mjs`

**Interfaces:**
- Consumes: Task 3、5、6、7、8 的全部匯出
- Produces: `node hooks/lessons-hook.mjs <SessionStart|PreToolUse|PostToolUse|UserPromptSubmit>`，stdin 為 Claude Code hook JSON（`session_id`、`cwd`、`tool_name`、`tool_input.file_path|notebook_path|command`、`prompt`），需要注入時 stdout 印 `{"hookSpecificOutput":{"hookEventName":<event>,"additionalContext":<text>}}`，一律 exit 0。

行為（細節照 spec §8.0–8.4）：
- `PreToolUse`：Edit／Write／MultiEdit／NotebookEdit 取檔案路徑 → `edit` 事件；Bash 取 `command` → `command` 事件；觸發且 `<lessonId>:<kind>` 未提醒過 → 注入 `reminderText`（多條串接），記入 `reminded`（元素格式 `<lessonId>:<edit|command|sessionStart>`）；Bash 符合時記入 `commands`。
- `PostToolUse`：Edit 類把 relPath 加入 `touched`、設 `wrote = true`；adopted 時首次寫入呼叫 `ensureGitignore`。
- `UserPromptSubmit`：`detectCorrection` 成立 → 每個條目 `appendCorrection`（unconfirmed；`unmatched` 時 lesson null），注入「剛記錄了 <id>（<lesson>），請跟使用者確認分類後執行 `trust-kit corrections label …`」，指令以 `node "${CLAUDE_PLUGIN_ROOT}/bin/trust-kit.mjs"` 形式寫出。
- `SessionStart`：`sessionStart` 條目提醒；`lessonStatus` 有建議時加一行（spec §8.4 範例格式）；`unclassifiedCount ≥ 2` 時加 §8.7 退路那一行。
- `resolveStore` 為 null、檔案在 repo 外 → 什麼都不做。
- `hooks.json` 四個事件各一個 command：`node "${CLAUDE_PLUGIN_ROOT}/hooks/lessons-hook.mjs" <Event>`；PreToolUse／PostToolUse matcher `Edit|Write|MultiEdit|NotebookEdit|Bash`；SessionStart matcher `startup|resume|clear|compact`。

- [ ] **Step 1: 寫失敗測試**（spawn hook，`input` 為 JSON 字串，`env.TRUST_KIT_HOME` 指向 temp）：
  - `first edit of a frontend file injects the reminder once`：第二次同 session 編輯另一前端檔 stdout 為空。
  - `edit outside the repo does nothing`（Review Focus 2）。
  - `malformed stdin exits 0 with no stdout`；`missing session_id exits 0 with no stdout`（Review Focus 1）。
  - `broken lessons.json still reminds and appends the settings error line`（Review Focus 4）。
  - `correction after a frontend edit appends unconfirmed and asks to confirm`。
  - `non-adopted repo: nothing written inside the repo`（`git status --porcelain` 空）。
  - `git push via Bash triggers unverified-done reminder`。
  - `SessionStart with two confirmed corrections mentions the suggestion`。
  - `hooks.json commands point to existing files`（解析 JSON，替換 `${CLAUDE_PLUGIN_ROOT}` 為 repo 根目錄後檔案存在）。
- [ ] **Step 2: 跑** `node --test test/lessons/hook.test.mjs` → FAIL（hook 檔不存在時 spawn 的 node 以非 0 結束 → 斷言失敗，屬行為失敗）。
- [ ] **Step 3: 實作 hook 與 hooks.json。**
- [ ] **Step 4: 跑** → PASS；`npm test`。
- [ ] **Step 5: Commit** `feat(lessons): Claude Code hook for reminders and correction capture`

### Task 10: `init` 與 `lessons export`

**Files:**
- Create: `src/lessons/init.mjs`、`src/lessons/export.mjs`
- Modify: `bin/trust-kit.mjs`
- Test: `test/lessons/init-export.test.mjs`

**Interfaces:**
- Consumes: `resolveStore`、`readCorrections`（Task 5、7）；`parseLesson`（Task 2）；`BANNED`（從 `test/boundaries.test.mjs` 搬到 `src/lessons/banned.mjs` 匯出，boundaries 測試改從該檔 import；boundaries 的字串掃描略過 `src/lessons/banned.mjs` 這一個檔，import 規則照舊）
- Produces:
  - `initProject(repoRoot): { created: string[], moved: number }`：建立 `.trust/`、`.trust/lessons.json`（`{ version: 1, stack: <偵測值>, recordQuote: false }`）；把 `~/.trust-kit/repos/<sha16>/corrections.jsonl` 內容追加到 `.trust/corrections.jsonl` 後刪除來源檔；已 adopted 再執行只回報不覆寫。
  - `exportLesson({ repoRoot, id, extraBanned?: string[] }): { json: string, problems: string[] }`：讀專案條目，移除專案路徑覆寫（`settings.paths` 不帶出），檢查 `BANNED`＋repo 根目錄資料夾名稱＋`extraBanned`；`parseLesson` 驗證。
  - CLI：`trust-kit init`；`trust-kit lessons export <id> [--out <file>] [--banned a,b]`，有 problems 印出並 exit 1、不寫檔。

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**：`init moves user-level corrections into the repo`；`init twice does not overwrite settings`；`export flags the repo folder name`；`export of a clean lesson writes a parseable file`。
- [ ] **Step 3: 跑** → FAIL。 **Step 4: 實作。** **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): init and lesson export for feeding back into trust-kit`

### Task 11: 候選檔 `trust-kit/candidate@1` 與 `candidates` 子指令

**Files:**
- Create: `src/lessons/candidates.mjs`
- Modify: `bin/trust-kit.mjs`
- Test: `test/lessons/candidates.test.mjs`

**Interfaces:**
- Consumes: `LAYERS`（`src/rules.mjs`）、`activeLessons`（Task 3）、`readCorrections`（Task 7）
- Produces:
  - `parseCandidate(text, label): Candidate`（丟 `LessonError`）；欄位照 spec §8.7：`format === 'trust-kit/candidate@1'`、`id` 符合 `^cand-\d{8}-[a-z0-9-]+$`、`source.tool ∈ {'pstack/correct','manual'}`、`occurrences ≥ 2`、`evidence.length ≥ 2`（每筆有 `correction`，或 `session`＋`date`）、`proposed.layer ∈ LAYERS`、`proposed.supervision ∈ {machine,reviewer,human}`、`proposed.condition` 非空、`decision ∈ {null,'accepted','rejected'}`。
  - `verifyCandidates({ repoRoot }): string[]`：解析 `.trust/candidates/*.json`；另查 `evidence[].correction` 存在於糾正紀錄、`matchesLesson` 不是 null 時必須是現有條目 id。
  - `decideCandidate(repoRoot, id, decision: 'accepted'|'rejected', today: 'YYYY-MM-DD'): void`：寫回 `decision` 與 `decidedAt`；`accepted` 且 `matchesLesson` 為 null 時印出「請起草專案條目 .trust/lessons/<id>.json」，不自動產生條目內容。
  - CLI：`trust-kit candidates verify`（問題逐行，exit 1）；`trust-kit candidates decide <id> --accept|--reject`。

- [ ] **Step 1: stub。**
- [ ] **Step 2: 寫失敗測試**：`parses the spec example`（spec §8.7 JSON，`evidence` 兩筆）；`occurrences 1 is rejected with field path`；`unknown source.tool rejected`；`evidence correction id must exist in corrections log`；`matchesLesson must be an active lesson id`；`decide writes decision and date`；`CLI verify exit 1 lists problems`。
- [ ] **Step 3: 跑** → FAIL。 **Step 4: 實作。** **Step 5: 跑** → PASS；`npm test`。
- [ ] **Step 6: Commit** `feat(lessons): candidate format and candidates CLI for mining results`

### Task 12: plugin 打包、skill、文件與驗收

**Files:**
- Create: `.claude-plugin/plugin.json`（name `trust-kit`、version `0.6.0`）、`.claude-plugin/marketplace.json`（單一 plugin，source `./`）、`skills/trust-lessons/SKILL.md`
- Modify: `package.json`（version `0.6.0`）、`README.md`（新增「經驗庫」段：安裝 plugin、`.trust/lessons.json` 欄位、子指令、寫檔位置、升級到 0.6.0；「搭配 pstack」小節：只裝官方 `cursor/plugins` `pstack/` 的 `correct`、**測試過的 pstack commit** 一欄（使用者試用尚未結束時寫「待試用結果」）、升級步驟照 spec §8.7、不推薦 `michael-denyer/pstack-claude`）
- Test: `test/lessons/acceptance.test.mjs`、`test/lessons/plugin.test.mjs`

SKILL.md 必須寫明（spec §8.2、§8.3、§8.7）：挖掘新類別的四步驟（工作樹乾淨才跑 → 呼叫 `/correct` 明確要求只出報告、不改檔不 commit，輸入含糾正紀錄 → 跑完工作樹除報告外有改動就停下回報、不還原 → 每類轉成 `.trust/candidates/<id>.json` 並跑 `candidates verify`，交使用者挑）；沒裝 pstack 時改為手動起草候選檔（`source.tool: manual`）；宣稱完成／push／部署前跑 `lessons check --session <id>`；收到「剛記錄了…」時先問使用者分類再 `corrections label`；使用者明顯在糾正但沒被記到時用 `corrections add`；`corrections.jsonl` 隨下一次 commit 提交；調嚴建議由使用者決定，同意後先實作檢查並登錄 `.trust/rules.json` 再 `lessons set`；回流用 `lessons export`，push 到 trust-kit 前取得使用者同意。指令一律寫成 `node "${CLAUDE_PLUGIN_ROOT}/bin/trust-kit.mjs" …`。

- [ ] **Step 1: 寫失敗測試**：
  - `plugin.json and package.json versions match 0.6.0`；`SKILL.md has name and description frontmatter`。
  - `acceptance: spec §9 scenarios 1–3`：temp web repo（無設定）→ hook PreToolUse 編輯 `src/App.tsx` 得提醒、含四個症狀與「未設定」→ UserPromptSubmit「這頁跑版了」記一筆 → CLI label confirmed 症狀「溢出」→ 再記一筆並 label → 新 session SessionStart 注入含 `screenshot-receipt` 與 `layout-matrix` 的建議 → `lessons set … --mode enforce --rule R1`（rules.json 有 enforced R1）→ `lessons verify` exit 0。
  - `acceptance: spec §9 scenario 5`：enforce 而無 rule → verify exit 1，訊息含缺的規則。
  - `SKILL.md mentions report-only /correct and manual fallback`：內容含 `/correct`、`只出報告`、`candidates verify`、`manual`。
  - `README pstack section has the tested commit field`。
- [ ] **Step 2: 跑** → FAIL。
- [ ] **Step 3: 補 plugin 檔、SKILL.md、README、版本。**
- [ ] **Step 4: 跑** `rm -rf node_modules && npm test` → 全 PASS。
- [ ] **Step 5: 手動驗證**：`claude plugin validate .`（若可用）或以 `--plugin-dir` 啟動一次 Claude Code，在 temp repo 編輯一個 `.tsx` 看到提醒；把輸出存到 `docs/superpowers/plans/2026-11-26-lessons-library-manual-check.md`。無法啟動時明記「未手動驗證」。
- [ ] **Step 6: Commit** `feat: package trust-kit as a Claude Code plugin with the lessons skill (0.6.0)`
- [ ] **Step 7: 停下取得使用者同意後**才 push 分支、開 PR、合併後打 tag `v0.6.0`。
