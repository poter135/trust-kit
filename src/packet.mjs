// Review packet: the page a human reads before approving deploys/releases. Every approval binds to the packet head.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { loadConfig } from './config.mjs';
import { scrubRepoRoot } from './paths.mjs';
import { EVIDENCE_SCHEMA } from './evidence.mjs';
import { matchesTestName } from './redgreen/judge.mjs';

export const PACKETS_DIR = '.trust/packets';
/** Stage 1 binds approvals to the git head only; batch-write plan hashes arrive in stage 2. */
export const BATCH_WRITE_UNSUPPORTED = '批次寫入計畫 hash 尚未支援（第二階段），不可核准';
const short = (s) => String(s ?? '').slice(0, 12);

/**
 * @typedef {{ n: number, item: string, kind: import('./items.mjs').Approval['kind']|null, target: string|null,
 *   commit: string, flagged: string[] }} PacketEntry
 *   `commit` is the packet head (git SHA). batch-write entries are flagged and not approvable in stage 1.
 * @typedef {{ id: string, markdown: string, entries: PacketEntry[], base: string, baseRef: string|null, head: string }} Packet
 * @typedef {{ id: string, entries: PacketEntry[], generatedAt: string, base: string, baseRef: string|null, head: string }} PacketRecord
 *   `base` is the merge-base the protected-change check diffed from; `baseRef` the branch it was computed with.
 */

/**
 * Per-item problems a reviewer must see before approving.
 * @param {import('./items.mjs').Item} item @param {import('./evidence.mjs').EvidenceBundle|null|undefined} ev @param {string} head
 * @param {string} repoRoot absolute paths under it in old bundles' `missing` are shown repo-relative
 * @returns {string[]}
 */
function itemFlags(item, ev, head, base, repoRoot) {
  const out = [];
  if (!Array.isArray(item.tests) || item.tests.length === 0) {
    out.push(`項目沒有列出證明它的測試（tests）：無法確認這個項目自己有紅燈。請在 .trust/items/${item.id}.json 加上 tests 後重跑 evidence`);
  }
  if (!ev) return [...out, `沒有證據包，請先執行 trust-kit evidence --item ${item.id} --run <CI run>`];
  if (ev.schema !== EVIDENCE_SCHEMA) {
    out.push(`證據包格式是 ${JSON.stringify(ev.schema)}，不是 ${EVIDENCE_SCHEMA}：舊版沒有從 CI run 下載紅綠燈、也沒有逐項檢查測試。請用目前的 trust-kit 重跑 evidence --run`);
  }
  if (typeof ev.redGreen?.base === 'string' && ev.redGreen.base !== base) {
    out.push(`紅綠燈的 base（${short(ev.redGreen.base)}）不是審查包的 base（${short(base)}）：CI 是對另一個分支判定的（例如疊在別的 PR 上），紅燈不代表對預設分支的改動。請在 PR 改以預設分支為 base 後重跑 CI 與 evidence`);
  }
  if (ev.commit !== head) out.push(`證據包是舊 commit 的：證據包 commit=${short(ev.commit)}，審查包 head=${short(head)}。請在目前 commit 重新執行 trust-kit evidence --item ${item.id}`);
  if (ev.redGreen?.verdict !== 'valid_red') out.push(`紅綠燈判定不是 valid_red：${ev.redGreen?.verdict ?? '（沒有判定）'}`);
  if (ev.complete !== true) {
    const missing = Array.isArray(ev.missing) && ev.missing.length > 0 ? ev.missing : ['（證據包未列出原因）'];
    for (const m of missing) out.push(`證據不完整：${scrubRepoRoot(repoRoot, m)}`);
  }
  return out;
}

/**
 * Builds the review packet. Pure apart from reading trust.config.json for the screenshots directory.
 * `base` is shown in the markdown, so it is part of the packet id; base === head flags every entry, because then the
 * packet shows no change at all (protected changes cannot be detected).
 * @param {{ repoRoot: string, base: string, baseRef?: string|null, head: string,
 *   items: { item: import('./items.mjs').Item, evidence: import('./evidence.mjs').EvidenceBundle|null }[],
 *   protectedChanges: string[] }} opts
 *   `head` is the full commit every approval binds to; `evidence: null` means no bundle was found.
 * @returns {Packet}
 */
export function buildPacket({ repoRoot, base, baseRef = null, head, items, protectedChanges }) {
  if (typeof base !== 'string' || !/^[0-9a-f]{40}$/.test(base)) throw new Error(`buildPacket: base must be a full commit SHA, got ${JSON.stringify(base)}`);
  const screensDir = loadConfig(repoRoot).evidence.screensDir;
  const protectedFlag = protectedChanges.length > 0 ? [`驗證系統有改動：${protectedChanges.join('、')}`] : [];
  const sameBase = base === head ? [`base 與 head 相同（${short(head)}）：這份審查包看不到任何改動，也偵測不到驗證系統改動。請在合併前從工作分支產生審查包`] : [];

  /** @type {PacketEntry[]} */
  const entries = [];
  const attention = [...sameBase.map((f) => `- ${f}`), ...protectedChanges.map((p) => `- 驗證系統改動：\`${p}\``)];
  const blocks = [];
  for (const { item, evidence } of items) {
    const flags = itemFlags(item, evidence, head, base, repoRoot);
    const mine = [];
    for (const a of item.approvals.length > 0 ? item.approvals : [null]) {
      const e = { n: entries.length + 1, item: item.id, kind: a ? a.kind : null, target: a ? a.target : null,
        commit: head, flagged: [...flags, ...sameBase, ...protectedFlag, ...(a?.kind === 'batch-write' ? [BATCH_WRITE_UNSUPPORTED] : [])] };
      entries.push(e);
      mine.push(e);
    }
    const nums = mine.map((e) => e.n).join('、');
    for (const f of flags) attention.push(`- 第 ${nums} 項（${item.id}）：${f}`);
    for (const e of mine) if (e.kind === 'batch-write') attention.push(`- 第 ${e.n} 項（${item.id}）：${BATCH_WRITE_UNSUPPORTED}`);

    const lines = [`## ${nums}. ${item.title}（${item.id}）`, '', `- 改了什麼：${item.title}`];
    lines.push('- 完成條件：');
    for (const a of item.acceptance.length > 0 ? item.acceptance : ['（未列出）']) lines.push(`  - ${a}`);
    lines.push('- 證明這個項目的測試：');
    const results = Array.isArray(evidence?.tests) ? evidence.tests : [];
    if (!Array.isArray(item.tests) || item.tests.length === 0) lines.push('  - （未列出）');
    for (const t of item.tests ?? []) {
      const r = results.find((x) => x.runnerId === t.runnerId && x.file === t.file && x.testName === t.testName);
      lines.push(`  - \`${t.file}\` › ${t.testName}：${r ? `${r.base} → ${r.head}${r.ok ? '' : '（不算紅燈）'}` : '（證據包沒有結果）'}`);
    }
    const ci = evidence?.redGreen?.ciRunUrl;
    lines.push(`- 紅綠燈：${evidence?.redGreen?.verdict ?? '（沒有證據包）'}${ci ? `（[CI](${ci})）` : '（沒有 CI 連結）'}`);
    const files = evidence?.screens?.files ?? [];
    if (files.length > 0) {
      lines.push('- 截圖：');
      for (const f of files) lines.push(`  - [${f.path}](${path.posix.join(screensDir, item.id, f.path)})（sha256 ${short(f.sha256)}）`);
    } else {
      lines.push('- 截圖：無');
    }
    lines.push('- 需要的核准：');
    for (const e of mine) {
      if (!e.kind) lines.push(`  - 第 ${e.n} 項：此項目沒有列出需要的核准（無法核准）`);
      else if (e.kind === 'batch-write') lines.push(`  - 第 ${e.n} 項：\`${e.kind}\`／\`${e.target}\`（${BATCH_WRITE_UNSUPPORTED}）`);
      else lines.push(`  - 第 ${e.n} 項：\`${e.kind}\`／\`${e.target}\`／commit \`${short(e.commit)}\``);
    }
    blocks.push(lines.join('\n'));
  }

  // Red→green tests in the CI reports that no item in this packet names (e.g. added after review): informational,
  // so the reviewer can ask for them to be listed in an item; they do not flag any entry.
  const named = (/** @type {{ runnerId: string, file: string, name: string }} */ u) => items.some(({ item }) =>
    (item.tests ?? []).some((t) => t.runnerId === u.runnerId && t.file === u.file && matchesTestName(u.name, t.testName)));
  const orphans = new Map();
  for (const { evidence } of items) {
    for (const u of Array.isArray(evidence?.unlistedRedGreen) ? evidence.unlistedRedGreen : []) {
      if (u && typeof u.file === 'string' && typeof u.name === 'string' && !named(u)) orphans.set(`${u.runnerId}\0${u.file}\0${u.name}`, u);
    }
  }
  const orphanSection = orphans.size === 0 ? [] : [
    '## 紅轉綠但沒有列進任何項目的測試', '',
    '這些測試在 CI 紅綠燈報告中 behavior_fail → pass，但這份審查包沒有任何項目列出它們（例如審查後才新增的測試）。若它們證明某個項目，請加進該項目的 `tests` 後重跑 evidence 與審查包；不影響核准。', '',
    ...[...orphans.values()].sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name))
      .map((u) => `- \`${u.file}\` › ${u.name}（runner ${u.runnerId}）`),
    '',
  ];

  const markdown = [
    '# 審查包', '', `head：\`${short(head)}\`（${head}）`, '',
    `base：\`${short(base)}\`（${base}）${baseRef ? `＝ merge-base(${baseRef}, head)` : ''}，驗證系統改動從這裡比對`, '',
    '## 需要注意', '', ...(attention.length > 0 ? attention : ['- 無']), '',
    ...orphanSection,
    blocks.join('\n\n'), '',
  ].join('\n');
  return { id: createHash('sha256').update(markdown).digest('hex').slice(0, 12), markdown, entries, base, baseRef, head };
}

/**
 * Writes `<out>` (markdown), `<out>.json` and `.trust/packets/<id>.json` (the copy `recordApproval` reads).
 * @param {{ repoRoot: string, packet: Packet, out: string }} opts
 * @returns {PacketRecord}
 */
export function writePacket({ repoRoot, packet, out }) {
  /** @type {PacketRecord} */
  const record = { id: packet.id, entries: packet.entries, generatedAt: new Date().toISOString(),
    base: packet.base, baseRef: packet.baseRef, head: packet.head };
  const json = `${JSON.stringify(record, null, 2)}\n`;
  const outAbs = path.resolve(repoRoot, out);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, packet.markdown);
  fs.writeFileSync(`${outAbs}.json`, json);
  const dir = path.join(repoRoot, PACKETS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${packet.id}.json`), json);
  return record;
}
