---
name: trust-lessons
description: Use when a trust-kit 經驗庫 reminder or「剛記錄了 c-…」note appears, before claiming work is done, pushing or deploying, when the user corrects you, when the user agrees to tighten a check, or when mining new kinds of mistakes (pstack /correct or manual candidates).
---

# trust-lessons：經驗庫的收尾、記錄與挖掘

trust-kit 的 hook 會在你碰到容易出錯的檔案或指令時提醒你、在使用者糾正你時記錄下來。這個 skill 規定你在收尾、被糾正、調嚴檢查與挖掘新類別時該做什麼。這些都是提醒，不是閘門；閘門是各專案自己的檢查（`.trust/rules.json` 規則表）。

## 怎麼執行 trust-kit 指令

每個 session 開始時，hook 會注入一行：

```
trust-kit CLI：node "/絕對路徑/bin/trust-kit.mjs"（session：<session id>）
```

下文的 `<trust-kit CLI>` 一律代表這一行冒號後面、`（session：` 之前的**整段指令**（含 `node` 與引號），原樣照抄；`<session id>` 是括號裡的值（resume、compact 後會重新注入）。不要自己拼 plugin 路徑或環境變數：plugin 的根目錄變數只在 hook 裡有值，你的 Bash 工具裡沒有。找不到這一行時（例如 context 被壓縮過），在專案裡若有 `node_modules/.bin/trust-kit` 就用它，否則請使用者告訴你 trust-kit 的位置，不要猜。

指令都在目標 repo 裡執行（`corrections` 以目前目錄判斷 repo，其他子指令可加 `--root <dir>`）。

## 1. 宣稱完成、push、部署之前

先執行：

```sh
<trust-kit CLI> lessons check --session <session id>
```

它列出本 session 改過的檔、跑過的指令觸發了哪些條目，這些條目在本專案 `warn`／`enforce` 的改善方法（交付前要做到的通過條件），以及待處理的調嚴建議。逐條做到或向使用者說明哪條沒做到、為什麼；不要把沒做到的寫成完成。

session id 用 SessionStart 那一行 `（session：<session id>）` 裡的值。context 裡找不到那一行時，用環境變數 `$CLAUDE_CODE_SESSION_ID`（例如 `--session "$CLAUDE_CODE_SESSION_ID"`）；兩者都沒有就告訴使用者無法執行收尾檢查，不要猜別的 session id（猜錯會拿到別的 session 的結果）。

輸出「沒有這個 session 的紀錄」不代表沒事：表示這個 session 還沒觸發過任何條目的紀錄，或 session id 錯了；確認 id 正確後照實告訴使用者。

## 2. 被糾正時

**收到「剛記錄了 c-…」**：hook 已把使用者這則訊息記成未確認（`unconfirmed`）。先問使用者：這是不是在糾正？屬於哪一類（猜測的條目對不對）？症狀用一句話怎麼描述？再依回答執行其一：

```sh
<trust-kit CLI> corrections label <id> <lesson> --symptom "<症狀>"    # 確認，歸到某條目
<trust-kit CLI> corrections label <id> none --symptom "<症狀>"        # 確認，但不屬於任何已知條目
<trust-kit CLI> corrections label <id> none --dismiss                 # 不是糾正（誤判）
```

`--dismiss` 一定要放在**最後**（它不帶值，放在中間會把下一個參數吃掉）。只有 confirmed 計入統計。

**使用者明顯在糾正，但沒有出現「剛記錄了」**（沒用到關鍵字）：問過分類後直接記一筆 confirmed：

```sh
<trust-kit CLI> corrections add --lesson <id|none> --files a.css,b.html --symptom "<症狀>" --session <session id>
```

**提交紀錄**：`.trust/corrections.jsonl` 由你在這個 session 的下一次 commit 一併提交（unconfirmed 的也提交，保留紀錄才能回溯誤判）；hook 不會自己 commit。未採用 trust-kit 的 repo 紀錄在使用者層級（`~/.trust-kit/repos/<…>/`），不用提交；之後在該 repo 跑 `<trust-kit CLI> init` 會搬進 `.trust/corrections.jsonl`。

## 3. 調嚴建議

SessionStart 或 `lessons status` 出現「30 天內第 N 次：建議 … 升 …」時，把建議和理由告訴使用者，**由使用者決定**。

- 使用者同意：若該改善方法的檢查還不存在，先在專案實作檢查（照專案的紅綠燈流程，測試要有行為失敗的紅燈），並在 `.trust/rules.json` 登錄規則、`status: "enforced"`、`check` 指向那個測試；然後才：

  ```sh
  <trust-kit CLI> lessons set <lesson> <remedy> --mode warn|enforce --rule <規則 id>
  ```

  `set` 寫入前會先檢查條目、方法與規則（warn／enforce 必須指向 `.trust/rules.json` 裡 enforced 的規則），有問題就 exit 1、不寫檔；寫入後再跑 `lessons verify`。失敗就照訊息補好，不要改成 `off` 了事。沒有檢查就宣稱 `enforce` 是本工具要防的事。
- 使用者拒絕：`<trust-kit CLI> lessons dismiss <lesson> --until <YYYY-MM-DD>`，期間不再提。
- 「可考慮放寬」只列給使用者看，永遠由使用者決定。

## 4. 挖掘新的一類錯

`lessons status` 或 SessionStart 說「有 N 筆未歸類糾正」時，向使用者提議挖掘；使用者同意才做。

**先確認 repo 已採用 trust-kit**（根目錄有 `trust.config.json` 或 `.trust/` 目錄）。沒有的話，在寫任何 `.trust/candidates/` 檔之前先跑 `<trust-kit CLI> init`（並 commit 它建立的檔）：否則糾正紀錄還留在 `~/.trust-kit`，`candidates verify` 會把候選檔引用的糾正 id 報成不存在。

### 有安裝 pstack 的 `/correct` 時

`/correct` 預設會直接改 repo、一類一個 commit。照下面四步，**只出報告**：

1. 確認工作樹乾淨：`git status --porcelain` 必須是空的。不乾淨就請使用者先處理（commit 或 stash），不跑。
2. 呼叫 `/correct`，明確要求：「只輸出候選報告（只出報告），不修改任何檔案、不 commit」。輸入來源除了對話紀錄，還要列出糾正紀錄：`.trust/corrections.jsonl`（未採用的 repo 是 `~/.trust-kit/repos/<…>/corrections.jsonl`）。
3. 跑完再看一次 `git status --porcelain`：除了報告檔以外有任何改動，就**停下來告訴使用者**哪些檔變了。不要自動還原（可能有使用者自己的檔）。
4. 把報告的每一類轉成候選檔 `.trust/candidates/<id>.json`（格式見下，`source.tool` 寫 `pstack/correct`、`source.version` 寫 pstack commit 前 12 碼、`source.report` 寫報告檔相對路徑），跑：

   ```sh
   <trust-kit CLI> candidates verify
   ```

   通過後交使用者挑選。

### 沒有安裝 pstack 時（手動起草）

依 `corrections.jsonl` 裡未歸類的 confirmed 紀錄（加上你記得的對話），把重複出現兩次以上的同一類錯手動起草成候選檔，`source.tool` 寫 `manual`，同樣跑 `candidates verify` 再交使用者挑。不要建議安裝 `michael-denyer/pstack-claude`。

### 候選檔格式（`trust-kit/candidate@1`）

```json
{
  "format": "trust-kit/candidate@1",
  "id": "cand-20261126-ui-copy-drift",
  "source": { "tool": "manual" },
  "summary": "改了行為沒有連帶改各語系文案",
  "occurrences": 2,
  "evidence": [ { "correction": "c-20261120-ab12" }, { "session": "<session id 前 8 碼>", "date": "2026-11-21" } ],
  "matchesLesson": null,
  "proposed": { "layer": "machine", "supervision": "machine", "check": "…", "condition": "…可判定的通過條件…" },
  "decision": null
}
```

`occurrences` ≥ 2、`evidence` 至少 2 筆（`correction` 要是紀錄裡真的有的 id）、`proposed.condition` 不能空。`matchesLesson` 不是 null 表示是既有條目的新症狀。

### 使用者挑選之後

```sh
<trust-kit CLI> candidates decide <id> --accept    # 或 --reject；已決定過要改加 --force
```

採用後照指令輸出做：新類別起草專案條目 `.trust/lessons/<id>.json`；既有條目的新症狀就加進該條目的 `symptoms` 或 remedy。需要新檢查時照第 3 節先實作並登錄規則表。最後跑 `<trust-kit CLI> lessons verify`。

## 5. 回流到 trust-kit

專案條目若值得放進 trust-kit 的通用經驗庫：

```sh
<trust-kit CLI> lessons export <id> --out <檔案>
```

它只檢查這幾件事，有問題就 exit 1 且不寫檔：內建禁用字（專案名稱與專案路徑）、repo 資料夾名稱、`--banned` 指定的字，以及 `triggers.paths` 裡不是 `flutter`／`web` 的 key；專案的路徑覆寫、模式與規則本來就不會輸出。**它不會擋 `triggers.paths` 裡只適用這個專案的 glob**（例如某個專案特有的目錄名），所以 export 前你要自己逐條看過 glob，改成通用寫法再輸出。之後在 trust-kit repo 開分支、放進 `lessons/`、跑 `npm test`。trust-kit 是公開 repo：**push、開 PR 前一定先取得使用者同意**。
