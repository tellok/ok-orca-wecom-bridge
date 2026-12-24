import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPr, highest } from '../scripts/release.mjs';

test('只允许原仓库的受管版本 PR 在对应合并提交发布', () => {
  const repo = { full_name: 'tellok/ok-orca-wecom-bridge' };
  const merge = 'a'.repeat(40),
    base = 'b'.repeat(40);
  const pr = {
    merged: true,
    merge_commit_sha: merge,
    head: { repo, ref: 'release/version-update' },
    base: { repo, ref: 'main' },
    body: '<!-- ci-toolkit:version-pr -->\nSource: ' + base + '\n',
  };
  checkPr(pr, merge, base);
  assert.throws(() => checkPr({ ...pr, head: { ...pr.head, repo: { full_name: 'fork/bridge' } } }, merge, base));
  assert.throws(() => checkPr({ ...pr, body: '' }, merge, base));
  assert.throws(() => checkPr(pr, base, base));
  assert.throws(() => checkPr(pr, merge, merge));
});
test('补发旧版本不覆盖更高稳定版，忽略草稿和预发布', () => {
  const releases = [
    { tag_name: 'v0.10.0' },
    { tag_name: 'v1.0.0', draft: true },
    { tag_name: 'v2.0.0', prerelease: true },
  ];
  assert.equal(highest('v0.9.9', releases), false);
  assert.equal(highest('v0.10.0', releases), true);
  assert.equal(highest('v0.10.1', releases), true);
  assert.throws(() => highest('v0.11.0-beta.1', releases));
});

import { versionCommits } from '../scripts/release.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('包含合并和后续普通提交的推送只识别版本合并 SHA', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'version-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8' },
    ).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'version');
  mkdirSync(join(dir, '.changeset'));
  writeFileSync(join(dir, '.changeset/release.json'), '{}');
  git('add', '.changeset/release.json');
  git('commit', '-qm', 'version');
  git('checkout', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'merge', 'version');
  const merge = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'ordinary');
  const tip = git('rev-parse', 'HEAD');
  assert.deepEqual(versionCommits(base, tip, dir), [merge]);
  assert.deepEqual(versionCommits(merge, tip, dir), []);
});
