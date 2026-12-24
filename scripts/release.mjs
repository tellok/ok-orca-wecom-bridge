import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
const git = (...args) => run('git', ...args);
const repo = 'tellok/ok-orca-wecom-bridge';
const api = (endpoint, ...args) => JSON.parse(run('gh', 'api', 'repos/' + repo + '/' + endpoint, ...args));
const list = (endpoint) => api(endpoint, '--paginate', '--slurp').flat();
const output = (key, value) => appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const record = '.changeset/release.json';
const sha = /^[a-f0-9]{40}$/;

export function checkPr(pr, merge, base) {
  assert.match(merge, sha);
  assert.match(base, sha);
  assert(pr.merged && pr.merge_commit_sha === merge);
  assert.equal(pr.base.repo.full_name, repo);
  assert.equal(pr.head.repo.full_name, repo);
  assert.equal(pr.base.ref, 'main');
  assert.equal(pr.head.ref, 'release/version-update');
  assert(pr.body?.includes('<!-- ci-toolkit:version-pr -->\nSource: ' + base + '\n'));
}
export function highest(tag, releases) {
  const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  assert.match(tag, stable);
  return releases
    .filter((r) => !r.draft && !r.prerelease && stable.test(r.tag_name))
    .every((r) => {
      const a = tag.slice(1).split('.'),
        b = r.tag_name.slice(1).split('.');
      const i = a.findIndex((v, i) => v !== b[i]);
      return i < 0 || BigInt(a[i]) > BigInt(b[i]);
    });
}

export function versionCommits(before, after, gitDir = '.') {
  return git(
    '-C',
    gitDir,
    'log',
    '--first-parent',
    '--diff-merges=first-parent',
    '--no-patch',
    '--reverse',
    '--format=%H',
    before + '..' + after,
    '--',
    record,
  )
    .split('\n')
    .filter(Boolean);
}

function discover() {
  const event = read(process.env.GITHUB_EVENT_PATH);
  assert.equal(process.env.GITHUB_REPOSITORY, repo);
  assert.equal(process.env.GITHUB_REF, 'refs/heads/main');
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  let commits;
  if (manual) {
    assert.match(event.inputs.merge_sha, sha);
    assert.match(event.inputs.pr, /^[1-9]\d*$/);
    commits = [event.inputs.merge_sha];
  } else {
    assert(!event.created && !event.deleted && !event.forced);
    assert.match(event.before, sha);
    assert.equal(event.after, git('rev-parse', 'HEAD'));
    commits = versionCommits(event.before, event.after);
  }
  const result = commits.map((merge) => {
    git('merge-base', '--is-ancestor', merge, 'HEAD');
    const base = git('rev-parse', merge + '^1');
    const data = JSON.parse(git('show', merge + ':' + record));
    assert.equal(data.source, base);
    assert.match(data.newVersion, /^\d+\.\d+\.\d+$/);
    const ids = manual
      ? [event.inputs.pr]
      : list('commits/' + merge + '/pulls')
          .filter((p) => p.merge_commit_sha === merge)
          .map((p) => p.number);
    assert.equal(ids.length, 1, '找不到唯一的版本合并请求');
    const pr = api('pulls/' + ids[0]);
    checkPr(pr, merge, base);
    assert.equal(git('rev-parse', merge + '^{tree}'), api('git/commits/' + pr.head.sha).tree.sha);
    return { base, merge, tag: 'v' + data.newVersion };
  });
  output('versions', JSON.stringify(result));
}

function pack() {
  const version = read(record).newVersion;
  assert.equal(read('package.json').version, version);
  assert.equal(read('dist/orca-plugin.json').version, version);
  assert.equal(process.env.TAG, 'v' + version);
  assert.equal(git('rev-parse', 'HEAD'), process.env.SOURCE);
  git('diff', '--exit-code', 'HEAD', '--', 'worker.mjs', 'mcp.mjs');
  const file = 'ok-orca-wecom-bridge_' + version + '.zip';
  // Fixed ZIP metadata and file order keep retries byte-identical.
  run(
    'python3',
    '-c',
    `
import sys,zipfile,pathlib
with zipfile.ZipFile("delivery/"+sys.argv[1],"w") as z:
 for name in ["LICENSE","THIRD_PARTY_NOTICES.txt","mcp.mjs","orca-plugin.json","panel.tsx","worker.mjs"]:
  data=pathlib.Path("dist",name).read_bytes()
  assert data
  z.writestr(name,data)
`,
    file,
  );
  const digest = createHash('sha256')
    .update(readFileSync('delivery/' + file))
    .digest('hex');
  writeFileSync('delivery/' + file + '.sha256', digest + '  ' + file + '\n');
  writeFileSync('delivery/notes.md', readFileSync('.release-notes.md'));
  output('hash', digest);
}

function assets() {
  const tag = process.env.TAG;
  const file = 'ok-orca-wecom-bridge_' + tag.slice(1) + '.zip';
  const entries = [file, file + '.sha256'].map((name) => ({
    name,
    path: 'delivery/' + name,
    hash:
      'sha256:' +
      createHash('sha256')
        .update(readFileSync('delivery/' + name))
        .digest('hex'),
  }));
  assert.equal(entries[0].hash, 'sha256:' + process.env.EXPECTED);
  assert.equal(readFileSync(entries[1].path, 'utf8'), process.env.EXPECTED + '  ' + file + '\n');
  writeFileSync('assets.json', JSON.stringify(entries));
  output('latest', highest(tag, list('releases')));
}

function confirm() {
  const tag = process.env.TAG;
  const release = api('releases/tags/' + tag);
  assert.equal(String(release.id), process.env.RELEASE_ID);
  assert(!release.draft && !release.prerelease);
  assert.equal(api('commits/' + tag).sha, process.env.SOURCE);
  for (const entry of read('assets.json')) {
    const asset = release.assets.find((a) => a.name === entry.name);
    assert.equal(
      asset.browser_download_url,
      'https://github.com/' + repo + '/releases/download/' + tag + '/' + entry.name,
    );
    const bytes = execFileSync(
      'gh',
      ['api', 'repos/' + repo + '/releases/assets/' + asset.id, '-H', 'Accept: application/octet-stream'],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), entry.hash);
  }
  if (highest(tag, list('releases'))) assert.equal(api('releases/latest').id, release.id);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  ({ discover, pack, assets, confirm })[process.argv[2]]();
}
