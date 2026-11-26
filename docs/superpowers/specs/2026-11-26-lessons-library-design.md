# 經驗庫：讓 trust-kit 記住容易犯的錯和改善方法

> 狀態：設計草稿（2026-11-26 使用者核准初版；同日依使用者決定改由 pstack `/correct` 負責挖掘，§8.6–8.7 修訂，同日再次核准）。未寫程式。

## 1. 為什麼要做

使用者原話（2026-11-26）：「我希望 trustkit 在我打造下一套系統的時候也能復用，也可以自動記得哪些是容易犯的錯、哪些需要監督……舉例來說，我很常遇到前端改壞的問題，我就希望我下個專案用 trustkit 後，他可以很快記起來，不會一直遇到。」釐清後：**「我其實只是要 trust kit 記住可能有這方面的問題，以及要怎麼改善。」**

現況：trust-kit（v0.5.0）只提供機制（規則表、紅綠燈、證據包、審查包、核准、item-gate）。「哪些錯常犯、怎麼擋」的知識全在 Vwake：`.trust/rules.json`（WA-1、WA-10、WA-12、WA-13、WA-14、WA-17、CLAUDE-9、CLAUDE-MAIN-SYNC）和 Vwake 專屬腳本。新專案用 trust-kit 會從零開始；之後的糾正也不會被記下來（2026-11-26 的重複錯誤報告是一次性人工挖掘）。

設計依據沿用信任階梯 spec（Vwake `docs/superpowers/specs/2026-11-25-trust-ladder-autonomous-deploy-design.md`）：被糾正時優先加確定性檢查，不要多寫一條文字規則；改善手段由強到弱：結構 → 機器擋 → 跑起來驗 → 文字 → 人看。

## 2. 做法（使用者選 A）

| 做法 | 內容 | 取捨 |
|---|---|---|
| **A 經驗庫＋提醒（選定）** | trust-kit 帶一份「容易犯的錯」清單（每類：何時會出事、症狀、改善方法由強到弱、各方法的通過條件與監督等級）。Claude 碰到相關檔案時自動提醒；使用者糾正時記一筆；同類第二次時建議調嚴。檢查程式先沿用專案已有的，新專案需要時再搬進 trust-kit | 最快讓新專案「第一天就知道要小心什麼」；檢查程式不是一裝就有 |
| B A＋檢查程式一起進 trust-kit | 新專案一裝就能跑 token 棘輪、截圖收據、版面矩陣 | 要先把 Vwake 腳本通用化，工作量數倍；之後可逐條從 A 升級 |
| C 只寫文字規則 | 放進 CLAUDE.md | 正是要避免的「多一條文字規則」 |

## 3. 目標、非目標、反目標

**目標**
- G1：新專案裝了 trust-kit 的 Claude Code plugin 後，**不需任何設定**，Claude 一碰到前端檔就知道「前端改壞」這類風險與改善方法。
- G2：使用者糾正時自動留下結構化紀錄；同一類 30 天內第 2 次，收尾時提出具體的調嚴建議，由使用者決定。
- G3：每個改善方法標示監督等級（機器擋／reviewer 看／人核准），並能看出這個專案目前哪些已啟用。
- G4：專案學到的新一類錯，可以匯出成 trust-kit 經驗庫的新條目。

**非目標**
- 把 Vwake 的檢查腳本搬進 trust-kit（那是做法 B，之後逐條做）。
- 自己寫挖掘（讀對話紀錄、分群找新類別）：交給 pstack `/correct`（§8.7）。
- 依賴 GitHub Actions：Vwake 的 Actions 因費用停用（2026-11-26），提醒與紀錄全部在本機（Claude Code hook＋CLI）。
- 自動啟用或自動升級檢查。

**反目標（出現就算失敗）**
- 每次編輯都跳提醒，使用者或 Claude 開始忽略它。
- 系統未經使用者同意就把檢查從「警告」改成「擋下」，或放寬檢查。
- 糾正紀錄把個資、憑證、對外未公開內容寫進會被 push 到公開 repo 的檔案。
- 經驗庫條目只寫「要小心」而沒有可判定的通過條件。
- trust-kit 原始碼或經驗庫出現特定專案名稱或路徑（違反 `test/boundaries.test.mjs` 的精神）。

## 4. 限制

- Node ≥ 22、純 `.mjs`＋JSDoc、免 build、`node:test`；`src/` 不得有專案名稱。
- 只在本機運作；CI 有就用，沒有也不影響本功能。
- trust-kit 是公開 repo（`poter135/trust-kit`）：push 前取得使用者同意。`package.json` 目前標 `private`／`UNLICENSED`，見 §10。
- Vwake 這次只讀不改；Vwake 接入是後續工作。

## 5. 整體結構

```
trust-kit/
  lessons/                    經驗庫（資料，不是程式；與專案無關）
    frontend-regression.json
    unverified-done.json
    stale-main.json
    stale-facts.json
  .claude-plugin/             Claude Code plugin 以 repo 根目錄為 plugin 根（實作計畫決定，
    plugin.json               因此 bin/、src/ 直接隨 plugin 安裝）
    marketplace.json
  hooks/hooks.json
  hooks/lessons-hook.mjs      呼叫 src/lessons/*.mjs
  skills/trust-lessons/SKILL.md
  vendor/picomatch/           取代 npm 依賴，git tag 安裝即可運作
  src/lessons/                載入、比對、紀錄、統計、建議
  bin/trust-kit.mjs           新增 lessons 子指令
專案端：
  .trust/lessons.json         （可選）這個專案的設定：路徑覆寫、各改善方法的狀態
  .trust/corrections.jsonl    糾正紀錄（commit 進 repo）
  .trust/lessons/<id>.json    （可選）專案自己的條目
  .trust/.session/            hook 的暫存狀態（gitignore）
```

安裝：使用者層級安裝 plugin（marketplace 指向 trust-kit repo 的 tag），所以**新專案還沒寫任何設定就已經有提醒與紀錄**（G1）。CLI 仍照現行方式以 git tag 安裝在各專案。

## 6. 經驗庫條目格式（`lessons/<id>.json`）

```json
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
    "correctionWords": ["改壞", "又壞", "跑版", "壞掉", "跟之前不一樣", "不像", "溢出", "看不到", "按不到", "broke the layout", "regressed", "overflow", "looks different"]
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
      "condition": "改動檔中寫死的色碼（hex、Color(0x…)）與字面字型的數量，每檔不得超過基準檔；基準只能往下修；超過即不通過。",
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
      { "remedy": "snapshot-compare", "to": "warn", "ifSymptom": "原本好的" }
    ] }
}
```

欄位規則：
- `triggers` 有三種，可並用（至少一種）：
  - `paths`：編輯的檔案符合（PreToolUse Edit／Write／MultiEdit／NotebookEdit）。
  - `commands`：Bash 指令符合任一正規表示式（PreToolUse Bash），例如 `^git push`、`deploy`、`upload`。
  - `sessionStart: true`：每個 session 開始時（SessionStart hook）。
- `strength`：`structure`／`machine`／`runtime`／`prose`／`human`，沿用 `src/rules.mjs` 的 `LAYERS`。
- `supervision`：`machine`（機器判定即可）、`reviewer`（另一個 agent 或人看證據）、`human`（使用者本人核准）。
- `defaultMode`：`off`／`warn`／`enforce`，新專案沒有設定時的建議值（僅用於提醒文字；trust-kit 不執行專案的檢查）。
- `condition` 必須是可判定的通過／不通過條件（反目標第 4 條）；schema 驗證要求非空，條目審查時人工把關。
- `triggers.paths` 以 stack 分組；專案用哪一組由 §7 決定。`!` 開頭為排除。
- `correctionWords` 是比對糾正用的關鍵字。

第一版經驗庫的四條（內容由建造者依 Vwake 重複錯誤報告第 1–4 類起草、去除專案名稱，交使用者審；報告在 `~/Library/Application Support/Claude/side-session-notes/local_f9d8b1f6-18ee-4aa9-8af4-5636a030ce6e/repeat-mistakes-report.md`，Vwake 現行對應規則見其 `.trust/rules.json` 的 WA-1、CLAUDE-MAIN-SYNC、WA-17）：

| id | 觸發 | 主要改善方法 |
|---|---|---|
| `frontend-regression` | `paths`（前端檔） | 如上 |
| `unverified-done` | `commands`（`git push`、部署、上傳類指令） | 動作前要求對應 exact commit 的證據收據（測試 exit 0 紀錄＋前端截圖）；red-green 有效紅燈 |
| `stale-main` | `sessionStart`＋`commands`（`git push`、`gh pr merge`） | 開工時落後預設分支就警告並列 commit 數；收尾時對動過的分支跑 `merge-base --is-ancestor`，未合且無理由即不通過 |
| `stale-facts` | `paths`（專案設定的文案目錄；預設 `docs/**`、`**/*.md`） | 數字同段需有出處或「截至日期」，超過 30 天警告；退休資料來源被讀取時提示 |

## 7. 專案設定（`.trust/lessons.json`，可選）

```json
{
  "version": 1,
  "stack": ["flutter", "web"],
  "paths": { "frontend-regression": { "web": ["public/**/*.{html,css,js}"] } },
  "remedies": {
    "frontend-regression": {
      "screenshot-receipt": { "mode": "enforce", "rule": "WA-1" },
      "style-token-ratchet": { "mode": "enforce", "rule": "WA-10" },
      "layout-matrix": { "mode": "enforce", "rule": "WA-10" }
    }
  },
  "disabled": [],
  "recordQuote": false,
  "local": [".trust/lessons/*.json"]
}
```

- **沒有這個檔時**：`stack` 自動偵測（有 `pubspec.yaml` → flutter；有 `package.json` 或 `*.html` → web），所有條目都啟用，各改善方法狀態顯示為「未設定（建議 <defaultMode>）」。
- `paths` 覆寫或補充條目的觸發路徑。
- `remedies.<lesson>.<remedy>.mode` 是這個專案的實際狀態；`rule` 指向 `.trust/rules.json` 的規則 id。`mode` 為 `warn`／`enforce` 時必須有 `rule`，而且該規則 `status` 是 `enforced`；`trust-kit lessons verify` 檢查這點（避免「宣稱已啟用但沒有檢查」）。
- `disabled`：這個專案不適用的條目 id（例如沒有前端）。
- `recordQuote`：是否在糾正紀錄存使用者原話摘要，**預設 `false`**（反目標第 3 條）；私有 repo 可自行開。
- 本檔加入 trust-kit 的自動受保護路徑（與 `trust.config.json` 相同），改動會在審查包標出，PR 不能悄悄放寬。

## 8. 執行時行為

### 8.0 在哪裡寫檔

plugin 裝在使用者層級，會進到任何 repo，所以寫檔分兩種：

- **已採用 trust-kit 的 repo**（根目錄有 `trust.config.json` 或 `.trust/`）：照 §5 寫 `.trust/corrections.jsonl` 與 `.trust/.session/`；第一次寫 `.trust/.session/` 時，若 `.gitignore` 沒有這行就追加 `.trust/.session/`。
- **其他 repo**（新專案還沒 init、別人的 repo）：**不在 repo 裡寫任何檔**。提醒照常；糾正紀錄與 session 狀態寫到使用者層級 `~/.trust-kit/repos/<repo 根目錄絕對路徑的 sha256 前 16 碼>/`（同樣的檔名）。之後在該 repo 執行 `trust-kit init`（新子指令：建立 `.trust/` 與 `.trust/lessons.json` 骨架），把使用者層級的紀錄搬進 repo。這樣新專案在 init 前被糾正的紀錄也不會遺失（G1、G2）。
- `corrections.jsonl` 不由 hook commit；Claude 在該 session 下一次 commit 時一併提交（skill 規定）。unconfirmed 也提交（統計只算 confirmed，保留紀錄才能回溯誤判）。

### 8.1 提醒（PreToolUse／SessionStart hook）

- 依條目的觸發種類：編輯的檔符合 `paths`、Bash 指令符合 `commands`、或 session 開始（`sessionStart`）；且這個 session 還沒提醒過該條目 → 以 `additionalContext` 注入一段提醒，不阻擋：
  ```
  [trust-kit 經驗庫] 前端改壞（frontend-regression）
  容易出的錯：…（symptoms）
  這個專案目前：截圖收據 enforce（WA-1）、樣式值棘輪 enforce（WA-10）、版面矩陣 未設定（建議 off）…
  交付前你要做到：…（mode 為 warn/enforce 的 condition，以及 supervision 為 reviewer/human 的項目）
  近 30 天此類糾正：1 次
  ```
- 每個 session、每個條目、每種觸發（`paths`／`commands`／`sessionStart`）只提醒一次（狀態記在 `.trust/.session/<session_id>.json`；2026-11-27 實作審查後決定，讓 stale-main 的開工提醒不會吃掉 push 前的提醒）。
- `commands` 比對前先把指令依 `&&`、`||`、`;`、`|`、換行切段，每段去掉開頭的 `VAR=值` 指派，並把 `git -C <路徑>` 視為 `git`；正規表示式對每一段分別比對（因此 `cd x && git push` 也會觸發）。同時記下本 session 改過的檔（PostToolUse 也記）。
- 目標檔所在 repo 沒有 git 時不提醒（不是專案）。

### 8.2 收尾提醒（skill `trust-lessons`）

skill 要求 Claude 在宣稱完成、push、部署前執行 `trust-kit lessons check --session <id>`：列出本 session 改過的檔觸發了哪些條目、這些條目在本專案 `warn`／`enforce` 的改善方法，以及待處理的調嚴建議。這是提醒，不是閘門；閘門仍是各專案自己的檢查（規則表）。

### 8.3 記錄糾正（UserPromptSubmit hook）

- 使用者訊息含任一啟用條目的 `correctionWords`，**且**本 session 曾觸發該條目（`paths` 條目：改過符合的檔；`commands` 條目：跑過符合的指令；`sessionStart` 條目：本 session 有任何 Edit／Write 或 Bash 寫入類指令）→ 在 `.trust/corrections.jsonl` 追加一筆 `status: "unconfirmed"`，並注入提醒請 Claude 跟使用者確認分類：
  ```json
  {"v":1,"id":"c-20261126-ab12","at":"2026-11-26T21:03:00+08:00","sessionId":"…","lesson":"frontend-regression",
   "status":"unconfirmed","files":["public/style.css"],"symptom":null,"quote":"(≤40 字摘要；recordQuote=false 時省略)"}
  ```
- 有糾正字但沒有對應條目的改動 → `lesson: null` 照樣記錄（未知類別），但只在本 session 有活動（改過檔或跑過觸發指令）時記，每個 session 最多一筆，超過 2000 字的訊息（多半是貼上的內容）不記（2026-11-27 最終審查後決定，避免一般對話被當成糾正）。
- Claude 確認後執行 `trust-kit corrections label <id> <lesson|none> [--symptom <文字>]`，`status` 改為 `confirmed` 或 `dismissed`（誤判）。只有 `confirmed` 計入統計。
- Claude 也可在使用者沒用關鍵字、但明顯在糾正時，直接 `trust-kit corrections add --lesson <id> --files … --symptom …`（skill 教它這樣做）。
- 紀錄檔 commit 進專案 repo（多帳號、多 session 共享；只追加不改寫，`label` 以追加一筆 `{"ref":"<id>","status":…}` 表示，避免合併衝突）。
- 寫入前用簡單規則遮蔽看似憑證的字串（長 base64、`sk-`、`AIza` 等前綴）。

### 8.4 調嚴建議

- `trust-kit lessons status`：每個條目在 `windowDays` 內的 confirmed 次數、各改善方法的專案狀態、達門檻的建議。
- SessionStart hook：有達門檻但尚未處理的建議時，注入一行（例：「前端改壞 30 天內第 2 次：建議截圖收據升 enforce、開版面矩陣，詳見 `trust-kit lessons status`」）。
- 使用者同意後，Claude 執行 `trust-kit lessons set <lesson> <remedy> --mode <m> --rule <ruleId>` 更新 `.trust/lessons.json`；若該改善方法的檢查還不存在，先在專案實作並登錄規則表（照既有 `rules verify` 與紅綠燈流程），再設 `mode`。
- 建議被使用者拒絕：`trust-kit lessons dismiss <lesson> --until <date>`，期間不再提。
- **放寬**：條目 90 天沒有 confirmed 糾正時（第一版不看檢查失敗紀錄，因為 trust-kit 目前沒有記錄專案檢查失敗的地方），`status` 只列出「可考慮放寬」，不注入提醒；永遠由使用者決定。

### 8.5 監督等級與信任階梯

- 每個改善方法的 `supervision` 表示「這類錯由誰把關」。`lessons status` 依專案狀態算出每個條目的實際把關者：有 `enforce` 的 `machine` 方法 → 機器擋；只有 `reviewer` → 需要 reviewer；有 `human` → 需要人核准。
- 對應信任階梯：某條目近 30 天有 confirmed 糾正時，`lessons status` 把它標為「近期出錯」；信任階梯第三階段判定可否無人值守時，碰到該條目觸發路徑的改動不得升級（第三階段實作時讀這個欄位；本設計只負責輸出）。

### 8.6 新條目與回流

找出「新的一類錯」（挖掘）交給 pstack 的 `/correct`（§8.7），trust-kit 不自己寫分群或分析。trust-kit 只做兩件事：

- `lessons status` 列出未歸類（`lesson: null` 或 `none`）的 confirmed 糾正筆數；達 2 筆時建議跑挖掘（§8.7）。
- 接收挖掘結果：候選檔 `.trust/candidates/<id>.json`（格式見 §8.7），由 `trust-kit candidates verify` 驗證格式。使用者挑選後，被採用的候選轉成專案條目 `.trust/lessons/<id>.json`（同 §6 格式），候選檔加 `"decision": "accepted" | "rejected"` 與日期保留作紀錄；需要新檢查時照既有規則表流程實作並登錄。
- `trust-kit lessons export <id>`：把專案條目輸出成可放進 trust-kit `lessons/` 的檔案，檢查不含專案名稱、路徑覆寫與引用（只保留通用 stack 路徑）。要回流時由 Claude 在 trust-kit 開分支 PR，**push 前取得使用者同意**。
### 8.7 挖掘：交給 pstack `/correct`（2026-11-26 使用者決定）

pstack（官方來源 `cursor/plugins` 的 `pstack/`，MIT）的 `/correct` 會讀對話紀錄，找出重複兩次以上的錯，依「架構 → 型別／lint → 測試 → 文件」決定擋法，並維護「規則 ↔ 誰在擋」的表，和 trust-kit 規則表是同一個想法。分工如下：

| 工作 | 誰負責 |
|---|---|
| 找出新的一類錯、建議擋在哪一層 | pstack `/correct` |
| 被糾正當下自動記錄（`/correct` 的輸入之一） | trust-kit hook（§8.3） |
| 跨專案可攜的經驗庫（preset） | trust-kit（§6、§7） |
| 已知類別的次數統計與調嚴建議、監督等級 | trust-kit（§8.4、§8.5） |
| 規則登記、紅綠燈、CI 強制（有 CI 時）、核對「已啟用的檢查真的存在」 | trust-kit（既有 `rules verify` 與 `lessons verify`） |

**只出報告，不改 repo。**`/correct` 預設會直接改 repo、一類一個 commit。trust-lessons skill 規定呼叫方式：

1. 先確認工作樹乾淨（`git status --porcelain` 為空）；不乾淨就請使用者先處理，不跑。
2. 呼叫 `/correct` 時明確要求「只輸出候選報告，不修改任何檔案、不 commit」，並把 `.trust/corrections.jsonl`（或 `~/.trust-kit/repos/<…>/corrections.jsonl`）列為輸入來源之一，連同對話紀錄。
3. 跑完再看一次工作樹：除了報告檔以外有任何改動，就停下來告訴使用者（不自動還原，因為可能有使用者自己的檔案）。
4. Claude 把報告的每一類轉成候選檔 `.trust/candidates/<id>.json`，跑 `trust-kit candidates verify`，再交使用者挑選。

**候選檔格式**（`trust-kit/candidate@1`）：

```json
{
  "format": "trust-kit/candidate@1",
  "id": "cand-20261126-ui-copy-drift",
  "source": { "tool": "pstack/correct", "version": "<pstack commit 前 12 碼>", "report": "<報告檔相對路徑>" },
  "summary": "改了行為沒有連帶改各語系文案",
  "occurrences": 3,
  "evidence": [ { "correction": "c-20261120-ab12" }, { "session": "<session id 前 8 碼>", "date": "2026-11-21" } ],
  "matchesLesson": null,
  "proposed": { "layer": "machine", "supervision": "machine", "check": "l10n 字串與程式常數比對 lint", "condition": "…可判定的通過條件…" },
  "decision": null
}
```

- `occurrences` ≥ 2、`evidence` 至少 2 筆、`proposed.condition` 非空、`proposed.layer` 屬 `LAYERS`，否則 `candidates verify` 失敗。
- `matchesLesson` 不是 null 時表示是既有條目的新症狀：採用後改為在該條目加 `symptoms` 或 remedy，不另立條目。

**沒有安裝 pstack 時的退路**（trust-kit 不依賴 pstack 也能完整運作 §8.1–8.5）：

- 糾正照常記錄；已知類別的統計、調嚴建議照常運作。
- 未歸類糾正達 2 筆時，`lessons status` 與 SessionStart 提醒改為：「有 N 筆未歸類糾正。可安裝 pstack 的 correct 分析（見 trust-kit README），或請 Claude 依紀錄手動起草候選檔」。手動起草的候選檔 `source.tool` 寫 `manual`，同樣走 `candidates verify`。
- 不提示安裝 `michael-denyer/pstack-claude`：它的 SessionStart hook 會把任務導到 poteto-mode，與 superpowers 等主流程衝突。

**版本與同步：**

- 只採用官方 `cursor/plugins` 的 `pstack/`，trust-kit README 記錄**測試過的 pstack commit**（固定版本）與安裝方式（只裝 `correct` 一個 skill 或使用者決定的子集，不整包）；trust-kit 不 vendored pstack。
- 升級：使用者決定要升時，在新 commit 上對一份固定的範例對話與範例 `corrections.jsonl` 跑一次 `/correct`（只出報告），確認仍能轉成合法候選檔，再更新 README 記錄的 commit。
- pstack skill 內的 Cursor 用語依其 `docs/harness/claude-code.md` 對照；需要改寫時放在使用者自己的 skill 目錄，不改上游。

**與使用者的 pstack 試用（2026-11-26 起，在 trust-kit repo 試 1～2 週）的關係：**

- 本設計只有「挖掘新類別」依賴 pstack，而且是軟依賴（有退路）。實作順序把 pstack 接入放在最後，試用結果出來前先做不依賴 pstack 的部分。
- 試用結果可能的影響：`/correct` 好用 → 照本節接入；`/correct` 好用但其他 skill 衝突 → 只裝 `correct`；`/correct` 不穩定、成本過高或常無視「只出報告」→ 退路（手動起草候選檔）變成主要做法，候選檔格式不變；試用中若發現 pstack 已能完成本設計其他部分（例如記錄糾正），再回來縮小 trust-kit 範圍。

### 8.8 經驗庫自身的檢查

- trust-kit 本身也有一條測試：`lessons/*.json` 全部通過 schema 驗證，且不含 `.trust/lessons.json` 以外才會出現的專案字樣（沿用 boundaries 的禁用字清單機制）。

## 9. 驗收：以「前端改壞」為例

1. **新專案第一天**（只裝 plugin，沒寫任何設定）：Claude 第一次編輯 `src/App.tsx`，收到 frontend-regression 提醒，內容列出 4 個症狀、5 個改善方法與通過條件，狀態皆為「未設定」；同 session 再編輯其他前端檔不再提醒。
2. **第一次糾正**：使用者說「這頁跑版了」→ `corrections.jsonl` 多一筆 unconfirmed；Claude 問使用者確認後 label 為 confirmed、症狀「溢出」。
3. **第二次糾正**（30 天內）：下一個 session 開始時注入調嚴建議（截圖收據升 enforce、版面矩陣開 warn）；使用者同意後，Claude 在專案實作檢查、登錄規則表、`lessons set`；之後提醒顯示新狀態，`lessons verify` 通過。
4. 使用者說「不是」但沒改前端檔 → 不記錄 frontend-regression。
5. `.trust/lessons.json` 把某方法設 `enforce` 卻沒有對應 enforced 規則 → `lessons verify` 失敗，訊息指出缺哪條規則。

每一條都要有自動測試（hook 以 stdin JSON 呼叫、CLI 以子行程呼叫），照 trust-kit 現行 red-green 流程。

## 10. 留給建造者的事

- plugin 的 marketplace 設定方式。已定（Claude 的判斷）：plugin 自帶完整 CLI，hook 與 skill 都以 `node ${CLAUDE_PLUGIN_ROOT}/…/bin/trust-kit.mjs` 呼叫，不依賴專案是否安裝；picomatch 以 vendored 副本（含 LICENSE）放進 plugin，因為 git tag 安裝不帶 `node_modules`。打包方式（plugin 目錄與 repo 根目錄的關係）由建造者決定。
- `.trust/.session/` 狀態的清理時機。
- glob 比對沿用現有 picomatch。
- 憑證遮蔽規則的細節。
- 中文以外的糾正字（英文 "broke"、"regression" 等）是否加入：建議加入，Claude 的判斷。

## 11. 本文件中 Claude 的判斷（使用者可推翻）

- 用 Claude Code plugin（使用者層級）傳遞提醒與紀錄，而不是每個專案各自設定 hook，才能達成「新專案不用設定就有」。
- 糾正紀錄 commit 進專案 repo，而不是放在 `~/.claude`：多帳號、多台機器都看得到，也能回溯。公開 repo 可設 `recordQuote: false`。
- 門檻：30 天內 2 次建議調嚴；90 天無糾正才列為可放寬，且只列不提醒。
- 關鍵字＋「本 session 改過相關檔」兩個條件都成立才記錄，降低誤判；並一律要 Claude 跟使用者確認分類。
- 條目觸發分 `paths`／`commands`／`sessionStart` 三種，讓「宣稱完成」「沒同步 main」這類跟檔案無關的錯也能提醒與記錄。
- 沒採用 trust-kit 的 repo 不寫任何檔，紀錄先放 `~/.trust-kit/`，`trust-kit init` 時搬進 repo；`recordQuote` 預設關。
- 糾正紀錄由 Claude 隨下一次 commit 提交，unconfirmed 也提交。
- 放寬建議第一版只看「90 天無 confirmed 糾正」。
- 候選檔格式 `trust-kit/candidate@1` 的欄位與驗證條件；`/correct` 跑完工作樹有改動時只停下回報、不自動還原；pstack 版本記在 README、不 vendored。
- 第一版經驗庫只放 4 條（報告第 1–4 類）；第 5 類（把能做的步驟丟給使用者）與其他類等有改善方法的通過條件再加。
- trust-kit 不執行專案的檢查，只提醒與核對「已宣稱啟用的檢查真的存在」；檢查程式要進 trust-kit 是做法 B，之後逐條做。
- `package.json` 的 `private`／`UNLICENSED` 與公開 repo 不一致：plugin 用 git tag 安裝不需要發 npm，本設計不改；授權條款請使用者另外決定。
