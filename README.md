# trust-kit

與專案無關、可重用的「可信度」工具：Node ESM CLI（純 `.mjs` + JSDoc，免 build，Node >= 22，測試用 `node:test`）。

## 用法

```sh
trust-kit <subcommand> [--flags]
trust-kit config --root <repo>   # 驗證並印出 trust.config.json
trust-kit red-green --base <rev> --head <rev> [--out <path>]
```

未知子指令 exit 2，並列出可用子指令；設定錯誤 exit 1，訊息含欄位路徑與修正方式。

### red-green

證明這次新增／修改的測試在改動前的程式碼上以「行為失敗」結束、改動後通過；載入／編譯失敗不算紅燈。

- **有效 base＝`git merge-base <base> <head>`**：diff 與 base checkout 都用 merge-base，所以 base 分支在分岔後自己改的測試不會被算進這次改動（傳 PR 目標分支的最新 SHA 也安全）。報告 `base` 是 merge-base，`requestedBase` 是呼叫者傳入的 rev 解析後的 SHA。
- 變更測試＝merge-base→head 間 `A`／`M` 且符合 runner `testGlobs` 的檔案（刪除不算，改名視為新增）。
- head 與 base 都在暫存 git worktree 跑（呼叫端未 commit 的改動不影響結果；設定檔讀 head commit 的版本）；base 那邊會先把 head 版本的變更測試檔複製進去。跑完一定移除 worktree。
- 判定依序：無變更測試 `no_tests`；head 上有變更測試不是 pass／skip `head_fail`；有一個測試在 base 上 behavior_fail、在 head 上 pass `valid_red`；base 上只有 load_fail，或 behavior_fail 的測試在 head 上已不存在（改名／刪除）`invalid_red`；其餘 `no_red`。
- **找不到模組不算行為失敗**：測試本體裡 `import`／`require` 一個不存在的檔案（訊息含 `ERR_MODULE_NOT_FOUND`、`MODULE_NOT_FOUND`、`Cannot find module`、`Cannot find package`）一律算 `load_fail`，等同「被測的程式還不存在」。斷言訊息剛好含這些字也會被算成 load_fail（寧可不算紅燈）。
- `--out` 寫 JSON 檔，否則 JSON 印到 stdout；一行結論印到 stderr。只有 `head_fail` 或工具錯誤（含 setup 失敗）exit 1。
- 在 GitHub Actions 裡報告的 `ciRunUrl` 由 `GITHUB_SERVER_URL`／`GITHUB_REPOSITORY`／`GITHUB_RUN_ID` 產生。0.4.0 起**沒有** `--ci-run-url`（傳了直接報錯）：本機報告不能被蓋上 CI 章。

#### 新模組（含新的檢查程式）怎麼拿到真的紅燈

全新的檔案（新模組、新元件、新的檢查程式）在 base 上不存在，測試若直接 `import`／`require` 它，base 上只會得到 load_fail（`invalid_red`；`evidence` 對該測試顯示「base 上載入失敗」），不算紅燈。這是刻意的：「模組不存在」證明不了測試會抓到錯誤的行為。可用的做法：

- **透過既有入口測**：新模組若由既有模組、路由、CLI 或 callable 使用，就讓測試呼叫那個 base 上已存在的入口並斷言新行為（例如「未購買呼叫既有的 callable 拿不到簽名網址」）。base 上入口存在但沒有新行為 → 斷言失敗 → behavior_fail。
- **新模組不存在時以斷言失敗**：在測試裡先判斷新檔是否存在（或用 `try { require(...) } catch` 拿到 `undefined`），不存在時讓每個測試以斷言失敗（例如 `assert.equal(typeof mod?.render, 'function')`），而不是在檔案頂層 import 失敗。只有被斷言保護的測試算紅燈，所以每個列進項目的測試都要以斷言開頭。
- 以上都不行時（純內部的新函式、沒有任何既有入口），這個項目對該部分**沒有紅綠燈證據**：測試仍要寫、仍要在 head 通過，但不要列進項目的 `tests`，並在項目的 `acceptance` 或審查說明寫明「新模組 X 無紅燈證據」，讓審查者知道證據包涵蓋的範圍。

把散文規則改成新的檢查程式也是同一個問題：base 上還沒有那支檢查程式。正確做法：

1. 測試先寫在 base 也存在的東西上：讓測試對 **base 上已經違反規則的內容**（真實檔案或固定的樣本）執行檢查，斷言「必須回報這些違規」或「必須拒絕」。
2. 檢查程式還不存在時，測試要能以**斷言**失敗，而不是載入失敗，例如：
   - 以子行程執行檢查（`spawnSync(node, [checker, ...])`），斷言 exit code／輸出：base 上檔案不存在 → exit code 不符 → behavior_fail；
   - 或把檢查邏輯寫在測試會呼叫的既有入口（hook、CLI 子指令）後面，base 上入口存在但不攔截 → 斷言失敗。
3. head 上同一個測試通過，`.trust/rules.json` 的 `check.testName` 要寫這個測試的名稱：規則證據只認該 testName 那一列 `behavior_fail → pass`，同檔其他測試變綠不算。

### item-gate（產品改動必須附項目）

```sh
trust-kit item-gate --base <rev> --head <rev> [--out <path>]
```

- merge-base→head 之間有檔案符合 `trust.config.json` 的 `itemGate.productPaths`，就必須**新增或修改**至少一個合法的 `.trust/items/<id>.json`（格式同項目檔；刪除、壞掉的項目檔不算），否則判定 `missing`。
- 不需要項目的產品改動（例如只改註解、搬檔），改為新增或修改 `.trust/exemptions/<名稱>.json`：`{ "reason": "為什麼不需要項目" }`，理由去空白後至少 10 個字。base 上已經有的豁免檔不算（每次改動都要寫自己的理由）。豁免理由會寫進報告與 CI summary。
- **設定從 merge-base 讀**，不讀這次改動本身：PR 不能替自己移除 `itemGate` 或把 `enforce` 改成 `warn`；新加的設定合併後才生效。base 沒有 `itemGate` → `not_configured`。
- **核准種類**（`itemGate.requiredApprovals`，可選）：`[{ "paths": ["public/**"], "kind": "hosting" }]`。改動碰到 `paths`（`ignorePaths` 除外，不限產品路徑）時，這次新增或修改的項目中至少一個要在 `approvals` 列出該 `kind`，否則判定 `missing_approval`（報告的 `missingApprovals` 列出種類與碰到的檔案）。避免「要部署 Hosting 的項目忘了列 hosting 核准，到審查包才發現無法核准」。只在判定原本會是 `item` 時檢查；豁免（`exempt`）代表沒有項目，不檢查。
- 判定：`not_configured`、`no_product_change`、`item`、`exempt`、`missing`、`missing_approval`。`--out` 寫 JSON 報告（`trust-kit/item-gate@1`）。只有 `missing`／`missing_approval` 且 `mode: "enforce"` 時 exit 1；`warn` 仍 exit 0。在 GitHub Actions 裡這兩種判定會輸出 `::warning::`（warn）或 `::error::`（enforce）註記。
- reusable workflow 先跑輕量的 `item-gate` job（不裝 Flutter／專案依賴），不合格時重的 `red-green` job 直接跳過。base 的 trust-kit 版本早於 0.5.0（沒有 item-gate）時略過並在 summary 註明。

### evidence（證據包）

```sh
trust-kit evidence --item <id> --run <GitHub Actions run id 或網址> [--screens <dir>] [--out <path>]
```

- **只接受 GitHub Actions run 產生的紅綠燈報告**：用 `gh api repos/<origin>/actions/runs/<id>` 查 run，必須是 `origin` 這個 repo、`head_sha` 等於目前 commit、已完成的 `pull_request` run，且其中的 red-green job（名稱 `red-green` 或 `<job> / red-green`）成功（紅綠燈 head_fail、protected 或 ledger verify 失敗的 run 都不算；同一 run 的其他 job 失敗不影響）；再用 `gh run download` 從該 run 下載 `trust-red-green` artifact，報告的 `head` 必須等於目前 commit，`ciRunUrl` 必須等於該 run 的網址。本機檔案一律不收（0.4.0 起沒有 `--red-green`）。需要已登入的 `gh`。
- **逐項證明**：項目檔 `.trust/items/<id>.json` 要列出證明它的測試 `tests: [{ "runnerId", "file", "testName" }]`。每個測試都要在報告中 `behavior_fail → pass`。`testName` 寫完整名稱，或巢狀名稱尾端的完整段落（node:test 與 Jest 都以 `describe > test` 表示巢狀）；名稱只是字尾相同的兄弟測試不算，對到不只一個測試也不算。整個 PR 的 `valid_red` 不能代替項目自己的紅燈；沒有列 tests 的項目永遠不完整。
- 項目有 `app`／`web` 時還要截圖證據（`screens collect` 產生、commit 相同、雜湊相符）。`screens collect` 也收文字讀回檔（`.txt`、`.log`，例如 E2E 跑完的 emulator 讀回），一樣記雜湊、事後被改會被抓到；但只有截圖／錄影（`.png .jpg .jpeg .webp .mp4 .mov`）算數，只有文字讀回的目錄仍不完整。
- 證據包格式 `trust-kit/evidence@2`：`redGreen` 記 run id、repo、run 網址（取自 GitHub API），`tests` 記每個測試的 base／head 結果。
- 證據包另記 `redGreen.base`（CI 判定用的 merge-base）與 `screensDir`（repo 內相對路徑），審查包重新驗證時使用。
- 證據包的 `unlistedRedGreen` 列出 CI 報告中紅轉綠、但這個項目沒有列出的測試（只是提醒，不影響完整與否）；審查包把「沒有任何項目列出」的這類測試列在「紅轉綠但沒有列進任何項目的測試」一節，例如審查後才新增、忘了補進項目的測試。
- 限制：一個 PR 若同時修改 workflow 讓它上傳假的 artifact，該 run 仍是「這個 repo 的 run」；`.github/workflows/**` 一律屬於受保護路徑，會在審查包標出，但不會被擋下（結構性修正在第三階段）。

### 項目檔（`.trust/items/<id>.json`）

```json
{
  "id": "S3",
  "title": "首次上架日期回填",
  "surfaces": ["functions", "web"],
  "acceptance": ["新上架的包寫入 firstPublishedAt", "既有包不被覆寫"],
  "approvals": [
    { "kind": "deploy-function", "target": "submitPackEdit" },
    { "kind": "deploy-function", "target": "applySubmission" },
    { "kind": "hosting", "target": "public/promo-cover.js" }
  ],
  "tests": [
    { "runnerId": "functions", "file": "functions/test/submitPackEdit.test.ts", "testName": "submitPackEdit > writes firstPublishedAt once" }
  ]
}
```

- `approvals` 是陣列，**每個部署目標一筆**：要部署 10 支函式就寫 10 筆 `deploy-function`（target 各為函式名），審查包每筆一個編號，`check-approval --kind deploy-function --target <函式>` 逐支比對；不要把多個目標塞進同一個 target 字串。target 是自由字串，由呼叫 `check-approval` 的部署工具決定格式（函式名、Hosting 站台或檔案、App 版本）。
- `tests[].testName`：完整名稱，或巢狀名稱尾端的完整段落，巢狀以 `describe > test` 表示（Jest 也一樣，不是以空白連接的 fullName）。不確定時看紅綠燈報告 `runners[].tests[].name`。
- 紅綠燈報告（`red-green --out` 或 CI artifact 的 `red-green.json`）格式：`{ schema, base, requestedBase, head, verdict, runners: [{ id, tests: [{ file, name, base, head }] }], newlyEnforced, ruleProblems?, generatedAt, ciRunUrl? }`；`base`／`head` 是 `pass`、`behavior_fail`、`load_fail`、`skip` 或 `absent`。

### packet／approve／check-approval（審查包與核准）

```sh
trust-kit packet --items B1,B2 [--head <rev>] --out review.md   # stdout 印出審查包 id
trust-kit approve --packet <id> --numbers 1,3 [--allow-flagged]
trust-kit check-approval --kind <deploy-function|hosting|app-release|batch-write> --target <t> --commit <sha>
```

- `packet`：**base 一律是 head 與預設分支的 merge-base**（`trust.config.json` 的 `defaultBranch`，預設 `main`；有 `origin/<分支>` 就用它，否則用本機分支）。base 寫進 markdown（因此也在審查包 id 裡）與紀錄；傳 `--base` 時其 merge-base 必須與此相同，否則拒絕（例如 `--base HEAD`）。base 等於 head（已合進預設分支、看不到任何改動）時所有編號都標為需要注意。
- 讀 `.trust/items/<id>.json`；`<evidence.outDir>/<id>.json` 只用來取得 CI run id 與截圖目錄，**每個項目的證據都在產生審查包時向 CI run 重新驗證**（因此需要已登入的 `gh`），手寫或過期的 `complete: true` 不會進到審查包。沒有 run id 的證據包標為需要注意。並從 base 偵測驗證系統改動。產出繁中 markdown：最上方「需要注意」（證據不完整、紅綠燈非 `valid_red`、沒有證據包、證據包不是 head 的 commit、證據包是 0.4.0 以前的格式、項目沒有列測試、CI 紅綠燈的 base 不是審查包的 base（例如疊在別的 PR 上）、base 等於 head、驗證系統改動），接著逐項列出編號、標題、完成條件、證明它的測試與其 base → head 結果、紅綠燈與 CI 連結、截圖、需要的核准（kind／target／commit 前 12 碼）。每個（項目, 核准）一個編號；沒有列核准的項目仍有編號但無法核准。審查包 id＝markdown 的 sha256 前 12 碼；另寫 `<out>.json` 與 `.trust/packets/<id>.json`（`{ id, entries, generatedAt, base, baseRef, head }`）。核准一律綁定審查包的 head（預設 `HEAD`）：部署的就是 head，所以每個項目的證據包也必須是 head 的。
- `approve`：審查包紀錄沒有 `base`（0.4.0 以前產生）時拒絕。把核准寫進 `.trust/approvals/<id>.json`（`approvedBy: "user-chat"`、`approvedAt`；同一審查包再次核准會合併）。審查包不存在、編號不存在、項目沒有核准種類時丟錯且不寫檔；有「需要注意」的編號要加 `--allow-flagged` 才能核准（驗證系統有改動時，所有編號都算需要注意）。
- `check-approval`：掃 `.trust/approvals/*.json`，只有 kind、target、commit 完全相同才 exit 0；不符 exit 1，原因列出核准的 commit 與目前的 commit，或「未核准」。`--commit` 若不是 40 碼 SHA 會先解析成完整 commit。
- **`batch-write` 第一階段不可核准**：核准只綁 git head，批次寫入需要以寫入計畫 hash 核准，要等第二階段。審查包對每個 `batch-write` 編號加上「批次寫入計畫 hash 尚未支援（第二階段），不可核准」；`approve` 即使加 `--allow-flagged` 也拒絕；`check-approval --kind batch-write` 一律 exit 1。
- 第一階段核准紀錄未綁定 session（哪個對話核准的不記錄、不比對），留待後續階段。
- 第一階段核准紀錄由 Claude 依使用者在對話中的回覆寫入，只防 commit 漂移、不防偽造；偽造由第三階段身份分離處理。

## 經驗庫（lessons library，0.6.0 起）

讓 Claude 記住容易犯的錯和改善方法：Claude 碰到符合條件的檔案或指令時注入提醒（不阻擋）、使用者糾正時記錄、同類糾正達門檻時建議調嚴檢查。條目在 `lessons/`（前端改壞、未驗證就說完成、落後 main、過期事實），與專案無關。

### 安裝 Claude Code plugin

repo 根目錄就是 plugin 根目錄（`.claude-plugin/plugin.json`、`.claude-plugin/marketplace.json`、`hooks/hooks.json`、`skills/trust-lessons/`），裝在**使用者層級**，所以新專案不寫任何設定就有提醒與紀錄：

```sh
claude plugin marketplace add poter135/trust-kit   # 或 trust-kit checkout 的本機路徑
claude plugin install trust-kit@trust-kit
```

`claude plugin marketplace add` 沒有指定 ref 的選項（2.1.222 的 `--help`），因此會裝 trust-kit repo 的預設分支；裝完用 `claude plugin list` 確認版本是你要的（本版 `0.6.0`），要固定版本可先把 trust-kit checkout 到 tag `v0.6.0`，再以本機路徑 `marketplace add`。

裝完重開 Claude Code。每個 session 開始時（含 resume、compact）hook 會注入一行 `trust-kit CLI：node "<絕對路徑>/bin/trust-kit.mjs"（session：<session id>）`；skill `trust-lessons` 規定 Claude 一律照抄這一行執行 trust-kit 指令，`lessons check --session` 用括號裡的 session id（不在 context 時退回 `$CLAUDE_CODE_SESSION_ID`）（plugin 根目錄的環境變數只在 hook 裡有值，Claude 的 Bash 工具裡沒有）。專案 CI 用的 CLI 仍照原本方式以 git tag 安裝。

### 會發生什麼

- **提醒**：編輯的檔符合條目的 `paths`（依專案 stack），或 Bash 指令符合 `commands`，或 session 開始（`sessionStart` 條目）→ 注入條目的症狀、本專案各改善方法的狀態（`off`／`warn`／`enforce`，沒設定時顯示「未設定（建議 …）」，不在交付清單上的方法在狀態行附上通過條件，供參考）、交付前要做到的通過條件、近 30 天的 confirmed 糾正次數。每個 session 對同一（條目, 觸發種類）只提醒一次，所以開工時的 stale-main 提醒不會吃掉 push 前那次。
- **指令比對**：Bash 指令先在引號外依 `&&`、`||`、`;`、`|`、換行切段，每段去掉開頭的 `NAME=值` 指派、`sudo` 與 `env` 指令（連同它的 `NAME=值`），並把 `git -C <路徑>`、`git -c <k=v>`、`git --no-pager` 視為 `git`，正規表示式逐段比對（`cd x && git push`、`env FOO=1 git push` 也會觸發）。
- **記錄糾正**：使用者訊息含條目的 `correctionWords`，且本 session 觸發過該條目 → 記一筆 `unconfirmed`，並請 Claude 跟使用者確認分類（`corrections label`）；有糾正字但沒有對應條目 → 記 `lesson: null`，但只在本 session 有活動（改過檔或跑過觸發指令）時記、每個 session 最多一筆。超過 2000 字的訊息（多半是貼上的內容）一律不記。只有 `confirmed` 計入統計。
- **調嚴建議**：條目在 `windowDays`（預設 30）天內 confirmed 達 `threshold`（預設 2）次 → SessionStart 注入建議，詳見 `lessons status`；使用者同意後先實作檢查、登錄 `.trust/rules.json`，再 `lessons set`。90 天沒有 confirmed 糾正的條目只在 `lessons status` 列為「可考慮放寬」。
- **收尾**：skill 要求 Claude 在宣稱完成、push、部署前跑 `lessons check --session <id>`。這是提醒，不是閘門。該 session 沒有任何狀態紀錄時輸出「沒有這個 session 的紀錄：可能尚未編輯或觸發任何條目」，不會當作沒事。

### 寫檔位置

- **已採用 trust-kit 的 repo**（根目錄有 `trust.config.json` 或 `.trust/` 目錄）：糾正紀錄 `.trust/corrections.jsonl`（只追加；`label` 以追加一筆 `{"ref":…}` 表示；由 Claude 隨下一次 commit 提交；兩個分支都追加時 git 會在這個檔衝突，所以 `trust-kit init` 會在 `.gitattributes` 加 `.trust/corrections.jsonl merge=union`，自己採用的 repo 也建議加這行）、session 狀態 `.trust/.session/<session id>.json`（第一次寫入時自動把 `.trust/.session/` 加進 `.gitignore`）。
- **其他 repo**：repo 裡**不寫任何檔**；寫到 `~/.trust-kit/repos/<repo 根目錄絕對路徑的 sha256 前 16 碼>/`（同樣的檔名）。環境變數 `TRUST_KIT_HOME` 可覆寫 `~/.trust-kit`（測試用）。`trust-kit init` 會把這裡的紀錄搬進 repo；repo 已採用但這裡還有紀錄時，SessionStart 會提醒跑 `init`。
- 目標檔不在 git repo 裡、或在另一個 repo 裡 → 不提醒、不記錄、不寫檔。
- `corrections.jsonl` 有半行或壞行時略過並計數，不中斷。

### `.trust/lessons.json`（可選）

```json
{
  "version": 1,
  "stack": ["flutter", "web"],
  "paths": { "frontend-regression": { "web": ["public/**/*.{html,css,js}"] } },
  "remedies": { "frontend-regression": { "screenshot-receipt": { "mode": "enforce", "rule": "WA-1" } } },
  "disabled": [],
  "dismissed": { "frontend-regression": "2026-12-31" },
  "recordQuote": false,
  "local": [".trust/lessons/*.json"]
}
```

- 沒有這個檔：`stack` 自動偵測（`pubspec.yaml` → flutter；`package.json` 或 `*.html` → web），全部條目啟用，改善方法都是「未設定」。
- `stack`：`flutter`／`web`。`paths`：補充條目的觸發路徑（每個 stack 一組 glob，`!` 開頭為排除）。
- `remedies.<條目>.<改善方法>`：`{ "mode": "off" | "warn" | "enforce", "rule": "<規則 id>" }`；`warn`／`enforce` 必須有 `rule`，且該規則在 `.trust/rules.json` 是 `enforced`（`lessons verify` 檢查）。
- `disabled`：不適用的條目 id。`dismissed`：使用者拒絕調嚴建議到某日（`lessons dismiss` 寫入）。
- `recordQuote`：是否在糾正紀錄存使用者原話摘要（≤ 40 字元、先遮蔽看似憑證的字串），**預設 `false`**。
- `local`：專案自己的條目檔（同 `lessons/` 格式）；repo 相對的 glob，不得是絕對路徑或含 `..`。
- **任何一個欄位不合法，hook 就對整個檔改用預設值**（仍照常提醒；設定錯誤只在該 session 第一次有 hook 輸出時附在尾端一次，通常就是 SessionStart 那一段）；`lessons verify` 以欄位路徑報出錯誤並 exit 1。
- 本檔一律是受保護路徑（與 `trust.config.json`、`.trust/rules.json` 相同），改動會在審查包標出。

### 子指令

```sh
trust-kit init                                    # 採用：建立 .trust/ 與 .trust/lessons.json、.gitignore 加 .trust/.session/、.gitattributes 加 corrections.jsonl merge=union、搬入採用前的紀錄；可重跑
trust-kit lessons verify                          # 檢查 .trust/lessons.json（條目／方法存在；warn/enforce 指向 enforced 規則）；有問題 exit 1
trust-kit lessons status [--json]                 # 各條目 confirmed 次數、把關者、調嚴／放寬建議、未歸類筆數
trust-kit lessons set <條目> <方法> --mode off|warn|enforce [--rule <id>]   # 先檢查條目／方法／enforced 規則，有問題 exit 1 不寫檔；寫入後跑 verify
trust-kit lessons dismiss <條目> --until <YYYY-MM-DD>   # 條目不存在或日期不合法 exit 1 不寫檔
trust-kit lessons check --session <id>            # 本 session 觸發的條目、warn/enforce 的通過條件、待處理建議（永遠 exit 0）
trust-kit lessons export <id> [--out <file>] [--banned a,b] [--allow a,b]   # 專案條目輸出成通用條目；含內建禁用字、repo 資料夾名、--banned 字或未知 stack key 則 exit 1 不寫檔（不檢查專案特有的 glob，輸出前自己看過）
trust-kit corrections add --lesson <id|none> [--files a,b] [--symptom <s>] [--session <id>]
trust-kit corrections label <id> <lesson|none> [--symptom <s>] [--dismiss]  # --dismiss 要放最後
trust-kit candidates verify                       # 檢查 .trust/candidates/*.json（trust-kit/candidate@1）
trust-kit candidates decide <id> --accept|--reject [--force]
```

`--root <dir>` 適用 `init`、`lessons`、`candidates`；`corrections` 以目前目錄判斷 repo。

### 限制

- Bash 指令不會讓 session 被算成「有寫入」：`sessionStart` 條目（例如 stale-main）的糾正記錄與 `lessons check` 只在本 session 用過 Edit／Write／MultiEdit／NotebookEdit 時才算觸發；只用 shell 改檔（`sed -i`、重新導向）不算（但若跑過符合 `commands` 的指令，仍以指令觸發）。
- stale-main 的通過條件引用收據欄位 `tests[].kind = "e2e"`（`.trust/receipts/<sha>.json`），但 trust-kit 目前**沒有定義收據格式**，也沒有檢查它；要 `warn`／`enforce` 該方法，專案得自己實作檢查並登錄規則。
- 提醒與 `lessons check` 都只是提醒；擋下來的是專案自己登錄在 `.trust/rules.json` 的檢查。

## 搭配 pstack（挖掘新的一類錯，可選）

找出「新的一類錯」交給 pstack 的 `/correct`；trust-kit 不依賴 pstack 也完整運作（沒有 pstack 時由 Claude 依紀錄手動起草候選檔，`source.tool: "manual"`）。

| 項目 | 內容 |
|---|---|
| 來源 | 只用官方 [`cursor/plugins`](https://github.com/cursor/plugins) 的 `pstack/`（MIT）；trust-kit 不 vendored pstack |
| 安裝範圍 | 只裝 `correct` 一個 skill（或使用者決定的子集），不整包安裝 |
| 測試過的 pstack commit | 待試用結果 |
| 呼叫方式 | 依 `skills/trust-lessons/SKILL.md`：工作樹乾淨才跑、要求 `/correct` 只出報告不改檔不 commit、跑完檢查工作樹、轉成 `.trust/candidates/<id>.json` 後 `trust-kit candidates verify` |

- **升級 pstack**：使用者決定要升時，在新 commit 上對一份固定的範例對話與範例 `corrections.jsonl` 跑一次 `/correct`（只出報告），確認仍能轉成通過 `candidates verify` 的候選檔，再更新上表的 commit。
- pstack skill 內的 Cursor 用語依其 `docs/harness/claude-code.md` 對照；需要改寫時放在使用者自己的 skill 目錄，不改上游。
- **不要裝 `michael-denyer/pstack-claude`**：它的 SessionStart hook 會把任務導到 poteto-mode，與 superpowers 等主流程衝突。

## trust.config.json（放在被檢查 repo 的根目錄）

```json
{
  "version": 1,
  "runners": [
    { "id": "backend", "adapter": "jest", "cwd": "server", "testGlobs": ["test/**/*.test.ts"] }
  ],
  "protectedPaths": ["ci/**"],
  "evidence": { "outDir": ".trust/evidence", "screensDir": ".trust/screens" },
  "ledger": { "path": ".trust/ledger.md" },
  "defaultBranch": "main"
}
```

- `defaultBranch`（可選，預設 `main`）：審查包 base 用的預設分支。
- `itemGate`（可選）：`{ "productPaths": ["src/**"], "ignorePaths": ["src/**/*.test.js"], "requiredApprovals": [{ "paths": ["public/**"], "kind": "hosting" }], "mode": "warn" | "enforce" }`，見上方 item-gate；`ignorePaths`（可選）裡的檔案永遠不算產品改動（例如放在產品資料夾裡的測試）。建議先 `warn` 一段時間觀察誤判再改 `enforce`。

- `adapter`：`flutter`、`jest`、`node-test` 之一；`command`（字串陣列）可選。
- `setup`（可選）：argv 陣列的陣列，例如 `[["npm", "ci"]]`、`[["flutter", "pub", "get"]]`。暫存 worktree 沒有安裝好的依賴，所以 red-green 會在 base 與 head 兩個 checkout 的 `<checkout>/<cwd>` 依序執行（不經 shell），只對有變更測試的 runner 執行，跑完才跑測試。任一指令失敗＝工具錯誤，訊息含 runner id、base／head、指令與 stderr 結尾。
- `protectedPaths` 一律自動加入 `trust.config.json`、`tools/trust-kit.version`、`.trust/rules.json`、`.trust/lessons.json`、`.github/workflows/**`。

## 邊界

`test/boundaries.test.mjs` 強制：`src/runners/` 以外只能 import `src/runners/index.mjs`；`src/` 不得出現任何特定專案名稱或路徑。

## 開發

```sh
npm install
npm test
```

## 升級到 0.6.0

- 新增經驗庫：Claude Code plugin（`.claude-plugin/`、`hooks/`、`skills/trust-lessons/`）與子指令 `init`、`lessons`、`corrections`、`candidates`，見上方「經驗庫」。不裝 plugin、不跑新子指令時，既有子指令行為不變。
- `.trust/lessons.json` 加入自動受保護路徑：之後改它的 PR 會在審查包標出。
- 同版併入 Vwake 試用缺口修正（PR #2）：
  - 新設定 `itemGate.requiredApprovals`（可選）：改動碰到指定路徑而項目沒列對應核准種類時，判定為 `missing_approval`。不設就沒有影響。
  - `screens collect` 也收 `.txt`／`.log` 文字讀回檔並比對雜湊，但不算截圖。
  - 證據會說明「base 載不到的新模組不算紅燈」，也會說明項目的測試為什麼不在紅綠報告裡。
  - 審查包會列出紅轉綠、但沒有被任何項目點名的測試。
- 專案把 `tools/trust-kit.version` 與 reusable workflow 一起升到 `v0.6.0`；要啟用提醒與紀錄另外安裝 plugin（使用者層級），要把紀錄放進 repo 則在專案跑一次 `trust-kit init` 並 commit `.trust/`。

## 升級到 0.5.0

- 新增 `item-gate` 子指令與 `itemGate` 設定（可選，沒設定就不檢查）。
- reusable workflow 改為兩個 job：`item-gate` → `red-green`（`needs`）。呼叫端把 `red-green.yml@v0.5.0` 與 `tools/trust-kit.version` 一起升級；版本仍由 base 決定，所以 item-gate 在升級合併後的下一個 PR 才開始判定。

## 升級到 0.4.0（不相容變更）

- `red-green --ci-run-url` 移除；呼叫端 workflow 要同時改用 `red-green.yml@v0.4.0`（它不再傳這個參數），並與 `tools/trust-kit.version` 一起升級。
- `evidence --red-green <file>` 改為 `evidence --run <run id|URL>`，需要已登入的 `gh`。
- 項目檔要加 `tests`；舊的 `evidence@1` 證據包與沒有 `base` 的審查包會被標出／不能核准，請重新產生。
- `packet --base` 變成可省略，且只能等於與預設分支的 merge-base。
- 測試本體裡找不到模組改算 `load_fail`；`valid_red` 需要同一個測試 `behavior_fail → pass`；規則證據只認 `check.testName` 那一列（名稱要唯一）。
- Jest 的測試名稱改為 `describe > test`（與 node:test 相同），`check.testName` 若寫了以空白連接的 Jest fullName 要改。
- `.github/workflows/**` 一律受保護；`packet` 會向 CI run 重新驗證每個證據包，需要 `gh`。
