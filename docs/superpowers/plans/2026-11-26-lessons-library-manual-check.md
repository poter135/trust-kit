# 經驗庫 plugin 手動驗證（Task 12 Step 5）

> 狀態：2026-11-27 實作者執行；`claude` CLI 2.1.222 (Claude Code)。路徑以 `<trust-kit checkout>`、`<temp repo>` 代替。

## 已驗證

### 1. `claude plugin validate`（非互動、不安裝）

```
$ claude plugin validate --strict .
Validating marketplace manifest: <trust-kit checkout>/.claude-plugin/marketplace.json

✔ Validation passed
exit=0
$ claude plugin validate --strict .claude-plugin/plugin.json
Validating plugin manifest: <trust-kit checkout>/.claude-plugin/plugin.json

✔ Validation passed
exit=0
```

`validate` 對 plugin.json 也會檢查 `skills/*/SKILL.md` 的 frontmatter 與 `hooks/hooks.json`：在暫存目錄複製一份、故意把 SKILL.md 的 frontmatter 刪掉並把 hooks.json 改成 `{"hooks": 5}`，同一指令輸出 `frontmatter: No frontmatter block found…`（warning）與 `hooks: Invalid input: expected record, received number`（error），exit 1。正式檔案沒有任何 warning／error（`--strict` 下 exit 0）。

### 2. hook 以 plugin 環境執行一次

在新建的暫存 git repo（只有 `package.json`，沒有任何 trust-kit 設定）裡，用 `CLAUDE_PLUGIN_ROOT=<trust-kit checkout>`、`TRUST_KIT_HOME=<暫存目錄>`，把 Claude Code 會送的 PreToolUse JSON（`tool_name: Edit`、`file_path: <temp repo>/src/App.tsx`）餵給 `node hooks/lessons-hook.mjs PreToolUse`：exit 0，`additionalContext` 為

```
[trust-kit 經驗庫] 前端改壞（frontend-regression）
容易出的錯：
- 新畫面不沿用既有 token／元件，風格跟其他頁不一樣
- 某語系、大字級或窄螢幕溢出或折行
- 原本好的畫面被後來的改動弄壞
- 宣稱完成但沒實際打開畫面看過
這個專案目前：
- screenshot-receipt 未設定（建議 warn）
- style-token-ratchet 未設定（建議 warn）
- layout-matrix 未設定（建議 off）
- snapshot-compare 未設定（建議 off）
- design-reference 未設定（建議 warn）
交付前你要做到：
- snapshot-compare（human 把關）：關鍵頁面截圖在固定環境（固定字型、裝置尺寸、OS 映像）與基準圖比對，像素差 > 0 即失敗；更新基準圖必須在項目檔寫理由並經使用者核准。
- design-reference（reviewer 把關）：新增頁面或元件檔時，收據的 designReference 欄位寫明對照的既有頁面或設計規範段落；空白即警告。
近 30 天此類糾正：0 次
```

暫存 repo 的 `git status --porcelain` 為空（未採用的 repo 不寫檔）。同一流程（含糾正、label、SessionStart 建議、init、set、verify）由 `test/lessons/acceptance.test.mjs` 自動驗證。

## 未驗證

- **沒有以 `claude --plugin-dir` 或安裝後的 plugin 啟動真正的 Claude Code session**（依指示不安裝到使用者的 Claude 設定、不開互動 session）。因此以下未經實機確認：Claude Code 是否實際載入 `hooks/hooks.json` 並在 Edit `.tsx` 時呼叫 hook、`${CLAUDE_PLUGIN_ROOT}` 在 hook 指令中的展開、`additionalContext` 是否出現在 Claude 的 context、skill `trust-lessons` 是否會被觸發、`claude plugin marketplace add` / `install` 對本 repo 是否成功。
- 建議使用者在可丟棄的設定下（例如另一個 `CLAUDE_CONFIG_DIR`）跑一次 `claude --plugin-dir <trust-kit checkout>`，在暫存 repo 讓 Claude 編輯一個 `.tsx`，確認看到上面的提醒與 SessionStart 的 `trust-kit CLI：` 行。
