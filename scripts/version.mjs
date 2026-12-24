import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import semver from 'semver';

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const [op, expected] = process.argv.slice(2);
assert(['plan', 'prepare', 'verify'].includes(op));
const source = run('git', 'rev-parse', 'HEAD');
const pkg = json('package.json'),
  manifest = json('orca-plugin.json');
assert.equal(pkg.version, manifest.version);
const plan = mkdtempSync(tmpdir() + '/version-') + '/plan.json';
run('pnpm', 'exec', 'changeset', 'status', '--allow-no-changes', '--output', plan);
const { releases } = json(plan);
if (!releases.length && op === 'plan') {
  console.log('没有待发布的变更');
  process.exit(0);
}
assert.equal(releases.length, 1);
const { name, oldVersion, newVersion, changesets } = releases[0];
assert.equal(name, pkg.name);
assert.equal(oldVersion, pkg.version);
assert(semver.gt(newVersion, oldVersion) && /^\d+\.\d+\.\d+$/.test(newVersion) && changesets.length);
const title = 'release: version update ' + oldVersion + ' -> ' + newVersion;
console.log(title);
if (op === 'plan') {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'title=' + title + '\n');
  process.exit(0);
}
assert.equal(run('git', 'status', '--porcelain'), '', '请在干净的独立工作区运行');
run('pnpm', 'exec', 'changeset', 'version');
assert.equal(json('package.json').version, newVersion);
const original = readFileSync('orca-plugin.json', 'utf8');
writeFileSync(
  'orca-plugin.json',
  original.replace('"version": "' + oldVersion + '"', '"version": "' + newVersion + '"'),
);
assert.deepEqual(json('orca-plugin.json'), { ...manifest, version: newVersion });
const change = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m)[1];
assert(change.startsWith(newVersion + '\n') && change.slice(newVersion.length).trim());
save('.changeset/release.json', { source, name, oldVersion, newVersion, changesets: changesets.sort() });
const notes =
  '# ' + name + ': `' + oldVersion + ' -> ' + newVersion + '`\n\n' + change.slice(newVersion.length).trim() + '\n';
writeFileSync('.release-notes.md', notes);
if (op === 'verify') {
  assert.match(expected, /^[0-9a-f]{40}$/);
  run('git', 'add', '-A');
  assert.equal(
    run('git', 'write-tree'),
    run('git', 'rev-parse', expected + '^{tree}'),
    '合并结果与基线重新生成的版本树不一致',
  );
}
