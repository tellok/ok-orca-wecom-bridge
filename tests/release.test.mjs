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
