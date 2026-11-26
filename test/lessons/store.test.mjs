import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveStore, readSession, writeSession, ensureGitignore } from '../../src/lessons/store.mjs';
import { makeRepo, commit, git } from '../redgreen/helpers.mjs';

const EMPTY = { reminded: [], touched: [], commands: [], wrote: false };
const STATE = { reminded: ['unverified-done:edit'], touched: ['src/a.mjs'], commands: ['git push'], wrote: true };

/** Runs fn with TRUST_KIT_HOME pointed at a fresh temp dir; cleans up the given dirs too. */
function withHome(fn, ...cleanup) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-home-')));
  const prev = process.env.TRUST_KIT_HOME;
  process.env.TRUST_KIT_HOME = home;
  try {
    return fn(home);
  } finally {
    if (prev === undefined) delete process.env.TRUST_KIT_HOME; else process.env.TRUST_KIT_HOME = prev;
    for (const d of [home, ...cleanup]) fs.rmSync(d, { recursive: true, force: true });
  }
}

test('adopted repo stores under .trust', () => {
  const repo = makeRepo();
  commit(repo, { 'trust.config.json': '{}\n', 'src/x.txt': 'x\n' });
  withHome(() => {
    const store = resolveStore(path.join(repo, 'src'));
    assert.deepEqual(store, { repoRoot: repo, adopted: true, dir: path.join(repo, '.trust') });
    writeSession(store, 'sess-1', STATE);
    assert.ok(fs.existsSync(path.join(repo, '.trust', '.session', 'sess-1.json')));
    assert.deepEqual(readSession(store, 'sess-1'), STATE);
  }, repo);
});

test('repo with only a .trust/ directory counts as adopted', () => {
  const repo = makeRepo();
  fs.mkdirSync(path.join(repo, '.trust'));
  withHome(() => assert.equal(resolveStore(repo)?.adopted, true), repo);
});

test('a plain file named .trust is not adoption', () => {
  const repo = makeRepo();
  commit(repo, { '.trust': 'not a dir\n' });
  withHome((home) => {
    const store = resolveStore(repo);
    assert.equal(store?.adopted, false);
    assert.ok(store.dir.startsWith(path.join(home, 'repos')));
  }, repo);
});

test('non-adopted repo writes nothing inside the repo', () => {
  const repo = makeRepo();
  commit(repo, { 'a.txt': 'a\n' });
  withHome((home) => {
    const store = resolveStore(repo);
    const sha16 = crypto.createHash('sha256').update(repo).digest('hex').slice(0, 16);
    assert.match(sha16, /^[0-9a-f]{16}$/);
    assert.deepEqual(store, { repoRoot: repo, adopted: false, dir: path.join(home, 'repos', sha16) });
    writeSession(store, 'abc_DEF-9', STATE);
    ensureGitignore(store);
    assert.equal(git(repo, 'status', '--porcelain'), '');
    assert.ok(fs.existsSync(path.join(home, 'repos', sha16, '.session', 'abc_DEF-9.json')));
    assert.deepEqual(readSession(store, 'abc_DEF-9'), STATE);
  }, repo);
});

test('symlinked repo path maps to the same user-level store', () => {
  const repo = makeRepo();
  const linkParent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-link-')));
  const link = path.join(linkParent, 'via-link');
  fs.symlinkSync(repo, link);
  withHome(() => assert.equal(resolveStore(link)?.dir, resolveStore(repo)?.dir), repo, linkParent);
});

test('outside git returns null', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-nogit-')));
  withHome(() => {
    assert.equal(resolveStore(dir), null);
    assert.equal(resolveStore(path.join(dir, 'does-not-exist')), null);
  }, dir);
});

test('readSession: missing or corrupt file → empty state', () => {
  const repo = makeRepo();
  fs.mkdirSync(path.join(repo, '.trust'));
  withHome(() => {
    const store = resolveStore(repo);
    assert.deepEqual(readSession(store, 'none'), EMPTY);
    fs.mkdirSync(path.join(repo, '.trust', '.session'), { recursive: true });
    for (const bad of ['{not json', '[]', 'null', '{"reminded":"x","wrote":1}']) {
      fs.writeFileSync(path.join(repo, '.trust', '.session', 'bad.json'), bad);
      assert.deepEqual(readSession(store, 'bad'), EMPTY, bad);
    }
  }, repo);
});

test('ensureGitignore appends once', () => {
  const repo = makeRepo();
  commit(repo, { 'trust.config.json': '{}\n', '.gitignore': 'node_modules/' });
  withHome(() => {
    const store = resolveStore(repo);
    ensureGitignore(store);
    ensureGitignore(store);
    const text = fs.readFileSync(path.join(repo, '.gitignore'), 'utf8');
    assert.equal(text, 'node_modules/\n.trust/.session/\n');
    writeSession(store, 's', STATE);
    assert.equal(git(repo, 'status', '--porcelain'), 'M .gitignore');
  }, repo);
});

test('ensureGitignore creates .gitignore when missing', () => {
  const repo = makeRepo();
  fs.mkdirSync(path.join(repo, '.trust'));
  withHome(() => {
    ensureGitignore(resolveStore(repo));
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), '.trust/.session/\n');
  }, repo);
});

test('rejects session id with path separators', () => {
  const repo = makeRepo();
  fs.mkdirSync(path.join(repo, '.trust'));
  withHome(() => {
    const store = resolveStore(repo);
    for (const id of ['../x', 'a/b', 'a\\b', '', '..', 'a.b', 'a b']) {
      assert.throws(() => writeSession(store, id, STATE), /session id/, id);
      assert.throws(() => readSession(store, id), /session id/, id);
    }
    assert.equal(fs.existsSync(path.join(repo, 'x.json')), false);
  }, repo);
});
