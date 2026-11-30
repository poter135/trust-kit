import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Text of a repo file, or '' when it does not exist (so a missing file fails an assertion, not the loader). */
const read = (rel) => { const f = path.join(root, rel); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
const json = (rel) => { const t = read(rel); return t ? JSON.parse(t) : {}; };
const SKILL = 'skills/trust-lessons/SKILL.md';

test('plugin.json and package.json versions match 0.6.0', () => {
  const plugin = json('.claude-plugin/plugin.json');
  const market = json('.claude-plugin/marketplace.json');
  assert.equal(plugin.name, 'trust-kit');
  assert.equal(plugin.version, '0.6.0');
  assert.equal(json('package.json').version, '0.6.0');
  assert.equal(market.plugins?.length, 1);
  assert.deepEqual([market.plugins[0].name, market.plugins[0].version, market.plugins[0].source], ['trust-kit', '0.6.0', './']);
  // no personal email in the published manifests.
  assert.doesNotMatch(read('.claude-plugin/plugin.json') + read('.claude-plugin/marketplace.json'), /@[\w-]+\.\w+/);
});

test('SKILL.md has name and description frontmatter', () => {
  const m = read(SKILL).match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, 'frontmatter missing');
  assert.match(m[1], /^name: trust-lessons$/m);
  assert.match(m[1], /^description: \S.{20,}$/m);
});

test('SKILL.md mentions report-only /correct and manual fallback', () => {
  const text = read(SKILL);
  for (const s of ['/correct', '只出報告', 'candidates verify', 'manual', 'git status --porcelain', 'lessons check --session',
    'corrections label', 'corrections add', '--dismiss', 'lessons set', '.trust/rules.json', 'lessons export', 'trust-kit CLI：']) {
    assert.ok(text.includes(s), `SKILL.md lacks ${s}`);
  }
  // ${CLAUDE_PLUGIN_ROOT} is not set in Claude's Bash tool: commands must use the CLI path from the SessionStart context.
  assert.doesNotMatch(text, /CLAUDE_PLUGIN_ROOT/);
  // the session id comes from the SessionStart line (fallback: $CLAUDE_CODE_SESSION_ID), never from a directory listing.
  assert.ok(text.includes('（session：'), 'SKILL.md must name the session id from the SessionStart line');
  assert.ok(text.includes('CLAUDE_CODE_SESSION_ID'));
  assert.doesNotMatch(text, /ls -t|最新修改/);
});

test('README pstack section has the tested commit field', () => {
  const text = read('README.md');
  const i = text.indexOf('## 搭配 pstack');
  assert.ok(i >= 0, 'README lacks the pstack section');
  const section = text.slice(i, text.indexOf('\n## ', i + 1) === -1 ? undefined : text.indexOf('\n## ', i + 1));
  assert.match(section, /測試過的 pstack commit[^\n]*待試用結果/);
  assert.ok(section.includes('cursor/plugins'), section);
  assert.ok(section.includes('michael-denyer/pstack-claude'), section);
  assert.ok(text.includes('## 升級到 0.6.0'));
  assert.ok(text.includes('## 經驗庫'));
});
