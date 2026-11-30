#!/usr/bin/env node
// trust-kit CLI: `trust-kit <subcommand> [--flags]`.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, TrustConfigError } from '../src/config.mjs';
import { repoTopLevel } from '../src/git.mjs';
import { runRedGreen } from '../src/redgreen/run.mjs';
import { verifyRules, rulesReport, RulesError } from '../src/rules.mjs';
import { detectProtectedChanges } from '../src/protected.mjs';
import { verifyLedger } from '../src/ledger.mjs';
import { collectScreens } from '../src/screens.mjs';
import { buildEvidence } from '../src/evidence.mjs';
import { ItemError, loadItem, assertItemId } from '../src/items.mjs';
import { buildPacket, writePacket } from '../src/packet.mjs';
import { recordApproval, checkApproval, ApprovalError } from '../src/approval.mjs';
import { resolveCommit, mergeBase, defaultBranchRef } from '../src/git.mjs';
import { displayPath } from '../src/paths.mjs';
import { runItemGate, gateOk, EXEMPTIONS_DIR } from '../src/item-gate.mjs';
import { ITEMS_DIR } from '../src/items.mjs';
import {
  verifyLessonSettings, loadLessonSettings, activeLessons, remedyState, setRemedyMode, dismissLesson, SETTINGS_FILE as LESSONS_FILE,
} from '../src/lessons/settings.mjs';
import { resolveStore, readSession, hasSession } from '../src/lessons/store.mjs';
import { appendCorrection, labelCorrection, readCorrections, CorrectionError } from '../src/lessons/corrections.mjs';
import { sessionLessons } from '../src/lessons/match.mjs';
import { lessonStatus, unclassifiedCount, unclassifiedHint } from '../src/lessons/status.mjs';
import { LessonError } from '../src/lessons/schema.mjs';
import { initProject } from '../src/lessons/init.mjs';
import { exportLesson } from '../src/lessons/export.mjs';
import { candidateFiles, decideCandidate, verifyCandidates, CANDIDATES_DIR } from '../src/lessons/candidates.mjs';

/** Thrown for bad CLI input; printed without a stack, exit 1 (or `exitCode`). */
class UsageError extends Error {
  /** @param {string} msg @param {number} [exitCode] */
  constructor(msg, exitCode = 1) { super(msg); this.exitCode = exitCode; }
}

/** @type {Record<string, { desc: string, run: (flags: Record<string, string|boolean>, positional: string[]) => number|Promise<number> }>} */
const SUBCOMMANDS = {
  config: {
    desc: 'validate trust.config.json and print the resolved config (--root <dir>, default cwd)',
    run(flags) {
      const root = typeof flags.root === 'string' ? flags.root : process.cwd();
      console.log(JSON.stringify(loadConfig(root), null, 2));
      return 0;
    },
  },
  'red-green': {
    desc: 'prove changed tests fail on base by behavior and pass on head (--base <rev> --head <rev> [--out <path>]); in GitHub Actions the report records the run URL from GITHUB_*; exit 1 only on head_fail or error',
    async run(flags) {
      for (const f of ['base', 'head']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`red-green: missing --${f} <rev>`);
      }
      if (flags['ci-run-url'] !== undefined) {
        throw new UsageError('red-green: --ci-run-url was removed in trust-kit 0.4.0: a report must never be stamped as CI by hand. In GitHub Actions the run URL comes from GITHUB_*; evidence only accepts reports it downloads from that run itself (evidence --run).');
      }
      const repoRoot = await repoTopLevel(process.cwd());
      const report = await runRedGreen({ repoRoot, base: /** @type {string} */ (flags.base), head: /** @type {string} */ (flags.head) });
      const json = `${JSON.stringify(report, null, 2)}\n`;
      if (typeof flags.out === 'string') {
        fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
        fs.writeFileSync(flags.out, json);
      } else {
        process.stdout.write(json);
      }
      const n = report.runners.reduce((a, r) => a + r.tests.length, 0);
      console.error(`red-green: ${report.verdict} (${n} test result(s), base ${report.base.slice(0, 12)}, head ${report.head.slice(0, 12)})`);
      for (const p of report.ruleProblems ?? []) console.error(`  rule ${p.ruleId}: ${p.problem}`);
      return report.verdict === 'head_fail' ? 1 : 0;
    },
  },
  'item-gate': {
    desc: `a change touching itemGate.productPaths must add/modify a valid ${ITEMS_DIR}/<id>.json or add ${EXEMPTIONS_DIR}/<name>.json { "reason" } (--base <rev> --head <rev> [--out <path>]); itemGate.requiredApprovals: such an item must list the approval kind its paths need; config is read from the merge-base; exit 1 only when missing/missing_approval and mode is enforce`,
    async run(flags) {
      for (const f of ['base', 'head']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`item-gate: missing --${f} <rev>`);
      }
      const repoRoot = await repoTopLevel(process.cwd());
      const r = await runItemGate({ repoRoot, base: /** @type {string} */ (flags.base), head: /** @type {string} */ (flags.head) });
      if (typeof flags.out === 'string') {
        fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
        fs.writeFileSync(flags.out, `${JSON.stringify(r, null, 2)}\n`);
      }
      const ok = gateOk(r);
      for (const p of r.problems) console.error(`✗ ${p}`);
      const lines = {
        not_configured: 'item-gate: not configured on base (no itemGate in trust.config.json); skipped',
        no_product_change: 'item-gate: ok, no product paths changed',
        item: `item-gate: ok, item(s) ${r.items.join(', ')}`,
        exempt: `item-gate: ok, exempt: ${r.exemptions.map((e) => `${e.file} (${e.reason})`).join('; ')}`,
        missing: `item-gate: ${r.mode === 'warn' ? 'WARN' : 'FAIL'}, product paths changed (${r.productChanges.slice(0, 5).join(', ')}${r.productChanges.length > 5 ? ', …' : ''}) `
          + `but no work item was added or modified. Fix: add or update ${ITEMS_DIR}/<id>.json, or, when no item is needed, `
          + `add ${EXEMPTIONS_DIR}/<name>.json with { "reason": "why no item is needed" }`,
        missing_approval: `item-gate: ${r.mode === 'warn' ? 'WARN' : 'FAIL'}, item(s) ${r.items.join(', ')} list no approval of a kind this change needs: `
          + (r.missingApprovals ?? []).map((m) => `${m.kind} (${m.paths.slice(0, 5).join(', ')}${m.paths.length > 5 ? ', …' : ''})`).join('; ')
          + `. Fix: add { "kind": "<kind>", "target": "<what is deployed>" } to the item's approvals (itemGate.requiredApprovals)`,
      };
      console.error(lines[r.verdict]);
      if ((r.verdict === 'missing' || r.verdict === 'missing_approval') && process.env.GITHUB_ACTIONS === 'true') {
        console.log(`::${ok ? 'warning' : 'error'}::${lines[r.verdict]}`);
      }
      return ok ? 0 : 1;
    },
  },
  rules: {
    desc: 'rules registry (.trust/rules.json): `rules verify` checks every enforced rule (exit 1 on problems); `rules report` prints a markdown table (--root <dir>, default cwd)',
    run(flags, positional) {
      const root = typeof flags.root === 'string' ? flags.root : process.cwd();
      const [action] = positional;
      if (action === 'verify') {
        const { ok, problems } = verifyRules({ repoRoot: root });
        for (const p of problems) console.error(`✗ ${p.problem}\n  修正：${p.fix}`);
        console.error(ok ? 'rules verify: ok' : `rules verify: ${problems.length} problem(s)`);
        return ok ? 0 : 1;
      }
      if (action === 'report') { process.stdout.write(rulesReport({ repoRoot: root })); return 0; }
      throw new UsageError(`rules: ${action ? `unknown action "${action}"` : 'missing action'}; use \`rules verify\` or \`rules report\``, 2);
    },
  },
  lessons: {
    desc: `lessons library (--root <dir>, default cwd): \`lessons verify\` checks ${LESSONS_FILE} (lesson/remedy ids exist; warn/enforce remedies name an enforced rule; exit 1 on problems); `
      + '`lessons status [--json]` lists confirmed corrections per lesson, guardian and escalation suggestions; '
      + '`lessons set <lesson> <remedy> --mode off|warn|enforce [--rule <id>]` and `lessons dismiss <lesson> --until <YYYY-MM-DD>` write the settings (both check the lesson id first, set also the remedy id and, for warn/enforce, an enforced rule; on a problem exit 1 and write nothing; set then runs verify); '
      + '`lessons check --session <id>` lists lessons this session triggered, their warn/enforce remedies and pending suggestions, or says the session has no record (always exit 0); '
      + '`lessons export <id> [--out <file>] [--banned a,b] [--allow a,b]` prints a project lesson as a trust-kit library file (exit 1 without writing when it names the project; --allow exempts folder-name/--banned terms, never the built-in banned list)',
    run(flags, positional) {
      const root = typeof flags.root === 'string' ? flags.root : process.cwd();
      const [action, ...args] = positional;
      const repoRoot = () => resolveStore(root)?.repoRoot ?? root;
      /** Lessons, settings, status and the corrections read, for the repo containing `root`. */
      const load = () => {
        const store = resolveStore(root);
        if (!store) throw new UsageError(`lessons ${action}: not inside a git repository; run it from the repo the lessons belong to`);
        const settings = loadLessonSettings(store.repoRoot);
        if (settings.error) console.error(`lessons ${action}: settings invalid, using defaults: ${settings.error}`);
        const lessons = activeLessons({ repoRoot: store.repoRoot, settings });
        const { items, skipped } = readCorrections(store);
        if (skipped > 0) console.error(`lessons ${action}: skipped ${skipped} malformed line(s) in the corrections log`);
        return { store, settings, lessons, corrections: items, status: lessonStatus({ lessons, settings, corrections: items, now: new Date() }) };
      };
      const suggestionText = (/** @type {{ remedy: string, to: string }[]} */ s) => s.map((x) => `${x.remedy} → ${x.to}`).join('、');
      /** @type {Record<string, () => number>} */
      const actions = {
        verify() {
          const problems = verifyLessonSettings({ repoRoot: repoRoot() });
          for (const p of problems) console.error(`✗ ${p}`);
          console.error(problems.length ? `lessons verify: ${problems.length} problem(s)` : 'lessons verify: ok');
          return problems.length ? 1 : 0;
        },
        status() {
          const { settings, lessons, corrections, status } = load();
          if (flags.json === true) { console.log(JSON.stringify(status, null, 2)); return 0; }
          const lines = [];
          for (const [i, s] of status.entries()) {
            const lesson = lessons[i];
            const remedies = lesson.remedies.map((r) => `${r.id} ${remedyState(settings, lesson.id, r.id).mode}`).join(', ');
            lines.push(`${s.id}（${s.title}）：近 ${lesson.escalation.windowDays} 天 ${s.confirmedInWindow} 次${s.recentError ? '（近期出錯）' : ''}；把關 ${s.guardian}；${remedies}`);
            if (s.suggestions.length > 0) lines.push(`  建議：${suggestionText(s.suggestions)}（同意後執行 trust-kit lessons set；拒絕則 trust-kit lessons dismiss）`);
            if (s.relaxable) lines.push('  可考慮放寬（90 天內無 confirmed 糾正）');
          }
          const n = unclassifiedCount(corrections);
          if (n >= 2) lines.push(unclassifiedHint(n));
          console.log(lines.join('\n'));
          return 0;
        },
        set() {
          const [lessonId, remedyId] = args;
          if (!lessonId || !remedyId) throw new UsageError('lessons set: usage: lessons set <lesson> <remedy> --mode off|warn|enforce [--rule <id>]', 2);
          if (typeof flags.mode !== 'string') throw new UsageError('lessons set: missing --mode off|warn|enforce', 2);
          const r = repoRoot();
          setRemedyMode(r, lessonId, remedyId, flags.mode, typeof flags.rule === 'string' ? flags.rule : undefined);
          console.error(`lessons set: ${lessonId} ${remedyId} → ${flags.mode} (${LESSONS_FILE})`);
          const problems = verifyLessonSettings({ repoRoot: r });
          for (const p of problems) console.error(`✗ ${p}`);
          return problems.length ? 1 : 0;
        },
        dismiss() {
          const [lessonId] = args;
          if (!lessonId) throw new UsageError('lessons dismiss: usage: lessons dismiss <lesson> --until <YYYY-MM-DD>', 2);
          if (typeof flags.until !== 'string') throw new UsageError('lessons dismiss: missing --until <YYYY-MM-DD>', 2);
          dismissLesson(repoRoot(), lessonId, flags.until);
          console.error(`lessons dismiss: ${lessonId} suggestions paused until ${flags.until} (${LESSONS_FILE})`);
          return 0;
        },
        check() {
          try {
            if (typeof flags.session !== 'string') throw new Error('missing --session <id>');
            const { store, settings, lessons, status } = load();
            if (!hasSession(store, flags.session)) {
              console.log(`lessons check: 沒有這個 session 的紀錄：可能尚未編輯或觸發任何條目（session ${flags.session}）`);
              return 0;
            }
            const state = readSession(store, flags.session);
            const hit = sessionLessons({ lessons, settings, state });
            if (hit.length === 0) { console.log('lessons check: this session triggered no lessons'); return 0; }
            const lines = [];
            for (const lesson of hit) {
              lines.push(`${lesson.id}（${lesson.title}）`);
              for (const r of lesson.remedies) {
                const st = remedyState(settings, lesson.id, r.id);
                if (st.mode === 'warn' || st.mode === 'enforce') lines.push(`  - ${r.id}（${st.mode}${st.rule ? `，${st.rule}` : ''}）：${r.condition}`);
              }
              if (!lesson.remedies.some((r) => remedyState(settings, lesson.id, r.id).mode !== 'off')) lines.push('  - （本專案尚未啟用此條目的檢查）');
              const s = status.find((x) => x.id === lesson.id);
              if (s && s.suggestions.length > 0) lines.push(`  待處理建議：${suggestionText(s.suggestions)}（詳見 trust-kit lessons status）`);
            }
            console.log(lines.join('\n'));
          } catch (e) {
            console.error(`lessons check: ${e instanceof Error ? e.message : String(e)}`);
          }
          return 0;
        },
        export() {
          const [id] = args;
          if (!id) throw new UsageError('lessons export: usage: lessons export <id> [--out <file>] [--banned a,b] [--allow a,b]', 2);
          const store = resolveStore(root);
          if (!store) throw new UsageError('lessons export: not inside a git repository; run it from the repo the lesson belongs to');
          const list = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);
          const { json, problems } = exportLesson({ repoRoot: store.repoRoot, id, extraBanned: list(flags.banned), allow: list(flags.allow) });
          if (problems.length > 0) {
            for (const p of problems) console.error(`✗ ${p}`);
            console.error(`lessons export: ${problems.length} problem(s); nothing written`);
            return 1;
          }
          if (typeof flags.out === 'string') {
            fs.writeFileSync(flags.out, json);
            console.error(`lessons export: ${id} → ${flags.out}`);
          } else process.stdout.write(json);
          return 0;
        },
      };
      if (action && Object.hasOwn(actions, action)) return actions[action]();
      throw new UsageError(`lessons: ${action ? `unknown action "${action}"` : 'missing action'}; use one of: ${Object.keys(actions).join(', ')}`, 2);
    },
  },
  candidates: {
    desc: `mining candidates (${CANDIDATES_DIR}/<id>.json, format trust-kit/candidate@1; --root <dir>, default cwd): \`candidates verify\` checks every candidate (format, evidence correction ids exist, matchesLesson is an active lesson; exit 1 on problems); `
      + '`candidates decide <id> --accept|--reject [--force]` records the decision and today\'s date (--force overwrites an earlier decision)',
    run(flags, positional) {
      const root = typeof flags.root === 'string' ? flags.root : process.cwd();
      const [action, ...args] = positional;
      const repoRoot = () => resolveStore(root)?.repoRoot ?? root;
      /** @type {Record<string, () => number>} */
      const actions = {
        verify() {
          const r = repoRoot();
          if (candidateFiles(r).length === 0) { console.error(`candidates verify: no candidates (${CANDIDATES_DIR}/)`); return 0; }
          const problems = verifyCandidates({ repoRoot: r });
          for (const p of problems) console.error(`✗ ${p}`);
          console.error(problems.length ? `candidates verify: ${problems.length} problem(s)` : 'candidates verify: ok');
          return problems.length ? 1 : 0;
        },
        decide() {
          const [id] = args;
          const usageText = 'candidates decide: usage: candidates decide <id> --accept|--reject [--force]';
          if (!id || (flags.accept === true) === (flags.reject === true)) throw new UsageError(usageText, 2);
          const decision = flags.accept === true ? 'accepted' : 'rejected';
          const d = new Date();
          const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
          const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
          const next = decideCandidate(repoRoot(), id, decision, today, { force: flags.force === true });
          console.error(`candidates decide: ${id} → ${decision} (${today})`);
          if (next) console.error(next);
          return 0;
        },
      };
      if (action && Object.hasOwn(actions, action)) return actions[action]();
      throw new UsageError(`candidates: ${action ? `unknown action "${action}"` : 'missing action'}; use one of: ${Object.keys(actions).join(', ')}`, 2);
    },
  },
  init: {
    desc: `adopt the repo containing --root (default cwd) for lessons: creates .trust/ and ${LESSONS_FILE} (detected stack) when missing, ignores .trust/.session/ in .gitignore, adds ".trust/corrections.jsonl merge=union" to .gitattributes, and moves corrections recorded before adoption (~/.trust-kit/repos/<hash>/) into .trust/corrections.jsonl; safe to re-run`,
    run(flags) {
      const store = resolveStore(typeof flags.root === 'string' ? flags.root : process.cwd());
      if (!store) throw new UsageError('init: not inside a git repository; run it from the repo to adopt (git init first for a new project)');
      const { created, moved } = initProject(store.repoRoot);
      console.error(created.length ? `init: created ${created.join(', ')}` : `init: already adopted; ${LESSONS_FILE} left as is`);
      console.error(`init: moved ${moved} correction line(s) into .trust/corrections.jsonl`);
      return 0;
    },
  },
  corrections: {
    desc: 'corrections log: `corrections add --lesson <id|none> [--files a,b] [--symptom <s>] [--session <id>]` records a confirmed correction and prints its id; `corrections label <id> <lesson|none> [--symptom <s>] [--dismiss]` confirms (or dismisses) one (repo from cwd)',
    run(flags, positional) {
      const store = resolveStore(process.cwd());
      if (!store) throw new UsageError('corrections: not inside a git repository; run it from the repo the correction belongs to');
      const lessonArg = (/** @type {unknown} */ v, /** @type {string} */ where) => {
        if (typeof v !== 'string' || !v) throw new UsageError(`corrections: missing ${where} <lesson id|none>`, 2);
        if (v === 'none') return null;
        const ids = activeLessons({ repoRoot: store.repoRoot, settings: loadLessonSettings(store.repoRoot) }).map((l) => l.id);
        if (!ids.includes(v)) throw new UsageError(`corrections: unknown lesson "${v}"; use one of: ${[...ids, 'none'].join(', ')}`);
        return v;
      };
      const symptom = typeof flags.symptom === 'string' ? flags.symptom : null;
      const [action, ...args] = positional;
      if (action === 'add') {
        const lesson = lessonArg(flags.lesson, '--lesson');
        const files = typeof flags.files === 'string' ? flags.files.split(',').map((f) => f.trim()).filter(Boolean) : [];
        const sessionId = typeof flags.session === 'string' ? flags.session : 'manual';
        const c = appendCorrection(store, { sessionId, lesson, status: 'confirmed', files, symptom }, { recordQuote: false });
        console.log(c.id);
        return 0;
      }
      if (action === 'label') {
        const [id, lessonId] = args;
        if (!id) throw new UsageError('corrections label: missing <id>', 2);
        const lesson = lessonArg(lessonId, 'label argument');
        labelCorrection(store, id, { lesson, status: flags.dismiss === true ? 'dismissed' : 'confirmed', symptom });
        console.error(`corrections: ${id} ${flags.dismiss === true ? 'dismissed' : 'confirmed'}`);
        return 0;
      }
      throw new UsageError(`corrections: ${action ? `unknown action "${action}"` : 'missing action'}; use one of: add, label`, 2);
    },
  },
  protected: {
    desc: 'list changed protected paths, one per line (--base <rev> --head <rev>; diffs from their merge-base; exit 0)',
    async run(flags) {
      for (const f of ['base', 'head']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`protected: missing --${f} <rev>`);
      }
      const repoRoot = await repoTopLevel(process.cwd());
      const paths = await detectProtectedChanges({ repoRoot, base: /** @type {string} */ (flags.base), head: /** @type {string} */ (flags.head) });
      for (const p of paths) console.log(p);
      return 0;
    },
  },
  ledger: {
    desc: '`ledger verify --base <rev> [--head <rev>] [--path <file>]`: the ledger must only be appended to since merge-base (exit 1 otherwise); path defaults to config ledger.path',
    async run(flags, positional) {
      const [action] = positional;
      if (action !== 'verify') throw new UsageError(`ledger: ${action ? `unknown action "${action}"` : 'missing action'}; use \`ledger verify\``, 2);
      if (typeof flags.base !== 'string') throw new UsageError('ledger verify: missing --base <rev>');
      const repoRoot = await repoTopLevel(process.cwd());
      const file = typeof flags.path === 'string' ? flags.path : loadConfig(repoRoot).ledger.path;
      const res = await verifyLedger({ repoRoot, path: file, base: flags.base, ...(typeof flags.head === 'string' ? { head: flags.head } : {}) });
      console.error(res.ok ? 'ledger verify: ok' : `ledger verify: ${res.problem}`);
      return res.ok ? 0 : 1;
    },
  },
  screens: {
    desc: '`screens collect --dir <d> --commit <sha>`: hash screenshots/recordings (.png .jpg .jpeg .webp .mp4 .mov) and text readbacks (.txt .log) into <d>/manifest.json; only screenshots/recordings satisfy an app/web item',
    async run(flags, positional) {
      const [action] = positional;
      if (action !== 'collect') throw new UsageError(`screens: ${action ? `unknown action "${action}"` : 'missing action'}; use \`screens collect\``, 2);
      for (const f of ['dir', 'commit']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`screens collect: missing --${f}`);
      }
      const repoRoot = await repoTopLevel(process.cwd());
      const commit = await resolveCommit(repoRoot, /** @type {string} */ (flags.commit));
      const dir = path.resolve(/** @type {string} */ (flags.dir));
      const m = collectScreens({ dir, commit });
      console.error(`screens collect: ${m.files.length} file(s) for ${commit.slice(0, 12)} → ${displayPath(repoRoot, path.join(dir, 'manifest.json'))}`);
      return 0;
    },
  },
  evidence: {
    desc: 'build the evidence bundle from a GitHub Actions run (--item <id> --run <run id|run URL> [--screens <dir>] [--out <path>], out defaults to <evidence.outDir>/<item>.json, commit = HEAD); fetches the run and its trust-red-green artifact with `gh` and checks repo (origin), commit and the item\'s own tests; exit 1 and list each gap when incomplete',
    async run(flags) {
      if (flags['red-green'] !== undefined) {
        throw new UsageError('evidence: --red-green was removed in trust-kit 0.4.0: a local report file is never accepted. Use --run <GitHub Actions run id or URL>; evidence downloads the trust-red-green artifact from that run itself.');
      }
      for (const f of ['item', 'run']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`evidence: missing --${f}`);
      }
      const repoRoot = await repoTopLevel(process.cwd());
      const itemId = /** @type {string} */ (flags.item);
      const opts = { repoRoot, itemId, commit: typeof flags.commit === 'string' ? flags.commit : 'HEAD',
        runId: /** @type {string} */ (flags.run) };
      if (typeof flags.screens === 'string') opts.screensDir = path.resolve(flags.screens);
      const bundle = await buildEvidence(opts);
      const out = typeof flags.out === 'string' ? path.resolve(flags.out) : path.join(repoRoot, loadConfig(repoRoot).evidence.outDir, `${itemId}.json`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`);
      if (bundle.complete) { console.error(`evidence: complete (${bundle.commit.slice(0, 12)}) → ${displayPath(repoRoot, out)}`); return 0; }
      for (const m of bundle.missing) console.error(`✗ ${m}`);
      console.error(`evidence: incomplete, ${bundle.missing.length} gap(s) → ${displayPath(repoRoot, out)}`);
      return 1;
    },
  },
  packet: {
    desc: 'build the review packet (--items B1,B2 [--head <rev>, default HEAD] --out <md> [--base <rev>]); base is always the merge-base of head with the default branch (config defaultBranch, origin/<it> if present) and is recorded; a --base whose merge-base differs is refused; also writes <md>.json and .trust/packets/<id>.json; prints the packet id',
    async run(flags) {
      for (const f of ['items', 'out']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`packet: missing --${f}`);
      }
      const repoRoot = await repoTopLevel(process.cwd());
      const head = await resolveCommit(repoRoot, typeof flags.head === 'string' ? flags.head : 'HEAD');
      const config = loadConfig(repoRoot);
      const outDir = config.evidence.outDir;
      const baseRef = await defaultBranchRef(repoRoot, config.defaultBranch);
      const base = await mergeBase(repoRoot, await resolveCommit(repoRoot, baseRef), head);
      if (typeof flags.base === 'string') {
        const given = await mergeBase(repoRoot, await resolveCommit(repoRoot, flags.base), head);
        if (given !== base) {
          throw new UsageError(`packet: --base ${flags.base} gives merge-base ${given.slice(0, 12)}, but the review base must be the merge-base with ${baseRef} (${base.slice(0, 12)}); omit --base`);
        }
      }
      const ids = /** @type {string} */ (flags.items).split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length === 0) throw new UsageError('packet: --items is empty');
      // The bundle on disk is only a pointer (its CI run id and screens dir): every bundle is rebuilt here from the
      // CI run, so a hand-written or stale `complete: true` never reaches the page the user approves.
      const items = [];
      for (const id of ids) {
        assertItemId(id);
        const item = loadItem(repoRoot, id);
        const file = path.join(repoRoot, outDir, `${id}.json`);
        let stored = null;
        try { stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { stored = null; }
        let evidence = null;
        if (stored) {
          const runId = stored?.redGreen?.runId;
          if (typeof runId !== 'string' || runId === '') {
            evidence = { schema: stored.schema, item, commit: stored.commit, redGreen: { verdict: null }, tests: [], checks: [], complete: false,
              missing: [`證據包沒有 CI run id，無法向 CI run 重新驗證。請執行 trust-kit evidence --item ${id} --run <CI run>`] };
          } else {
            const opts = { repoRoot, itemId: id, commit: head, runId };
            if (typeof stored.screensDir === 'string' && !stored.screensDir.startsWith('<')) opts.screensDir = path.join(repoRoot, stored.screensDir);
            evidence = await buildEvidence(opts);
          }
        }
        items.push({ item, evidence });
      }
      const protectedChanges = await detectProtectedChanges({ repoRoot, base, head });
      const packet = buildPacket({ repoRoot, base, baseRef, head, items, protectedChanges });
      const out = path.resolve(/** @type {string} */ (flags.out));
      writePacket({ repoRoot, packet, out });
      const flagged = packet.entries.filter((e) => e.flagged.length > 0).length;
      console.log(packet.id);
      console.error(`packet ${packet.id}: ${packet.entries.length} entr(ies), ${flagged} flagged, base ${base.slice(0, 12)} (merge-base with ${baseRef}), head ${head.slice(0, 12)} → ${displayPath(repoRoot, out)}`);
      return 0;
    },
  },
  approve: {
    desc: 'record the user\'s chat approval of packet entries (--packet <id> --numbers 1,3 [--allow-flagged]) into .trust/approvals/<id>.json',
    async run(flags) {
      for (const f of ['packet', 'numbers']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`approve: missing --${f}`);
      }
      const numbers = /** @type {string} */ (flags.numbers).split(',').map((s) => s.trim());
      if (!numbers.every((s) => /^[1-9]\d*$/.test(s))) throw new UsageError(`approve: --numbers must be positive integers, e.g. 1,3`);
      const repoRoot = await repoTopLevel(process.cwd());
      const rec = recordApproval({ repoRoot, packetId: /** @type {string} */ (flags.packet), numbers: numbers.map(Number), allowFlagged: flags['allow-flagged'] === true });
      console.error(`approve: packet ${rec.packetId}, approved ${rec.entries.map((e) => e.n).join(',')} (head ${String(rec.head).slice(0, 12)})`);
      return 0;
    },
  },
  'check-approval': {
    desc: 'exit 0 only if an approval record covers --kind <k> --target <t> --commit <sha> exactly; exit 1 with the reason otherwise',
    async run(flags) {
      for (const f of ['kind', 'target', 'commit']) {
        if (typeof flags[f] !== 'string') throw new UsageError(`check-approval: missing --${f}`);
      }
      const repoRoot = await repoTopLevel(process.cwd());
      let commit = /** @type {string} */ (flags.commit);
      if (flags.kind !== 'batch-write' && !/^[0-9a-f]{40}$/.test(commit)) commit = await resolveCommit(repoRoot, commit);
      const res = checkApproval({ repoRoot, kind: /** @type {string} */ (flags.kind), target: /** @type {string} */ (flags.target), commit });
      console.error(res.ok ? `check-approval: ok (${flags.kind}/${flags.target}/${commit})` : `check-approval: ${res.reason}`);
      return res.ok ? 0 : 1;
    },
  },
};

/** @param {string[]} args @returns {{ flags: Record<string, string|boolean>, positional: string[] }} */
function parseArgs(args) {
  /** @type {Record<string, string|boolean>} */
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const [k, v] = a.slice(2).split(/=(.*)/s, 2);
    if (v !== undefined) flags[k] = v;
    else if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) flags[k] = args[++i];
    else flags[k] = true;
  }
  return { flags, positional };
}

function usage() {
  return ['Usage: trust-kit <subcommand> [--flags]', 'Subcommands:',
    ...Object.entries(SUBCOMMANDS).map(([n, s]) => `  ${n}  ${s.desc}`)].join('\n');
}

const [sub, ...rest] = process.argv.slice(2);
if (!sub || !Object.hasOwn(SUBCOMMANDS, sub)) {
  console.error(`${sub ? `Unknown subcommand: ${sub}` : 'Missing subcommand'}\n${usage()}`);
  process.exit(2);
}
try {
  const { flags, positional } = parseArgs(rest);
  process.exitCode = await SUBCOMMANDS[sub].run(flags, positional);
} catch (e) {
  if (e instanceof UsageError) { console.error(e.message); process.exit(e.exitCode); }
  if (e instanceof TrustConfigError || e instanceof RulesError || e instanceof LessonError || e instanceof CorrectionError || e instanceof ItemError || e instanceof ApprovalError) { console.error(e.message); process.exit(1); }
  console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
  process.exit(1);
}
