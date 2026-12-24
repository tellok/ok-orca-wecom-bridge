import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const strict = process.env.TOOLCHAIN_STRICT || '0';
if (!['0', '1'].includes(strict) || process.argv.length > 2) throw Error('仅支持 TOOLCHAIN_STRICT=0 或 1，无命令参数');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const node = readFileSync('.node-version', 'utf8').trim();
if (
  !semver.valid(node) ||
  pkg.engines?.node !== node ||
  (existsSync('.nvmrc') && readFileSync('.nvmrc', 'utf8').trim() !== node)
)
  throw Error('请对齐 Node 版本声明');
const manager = pkg.devEngines?.packageManager;
if (manager && (manager.name !== 'pnpm' || pkg.packageManager)) throw Error('请核对唯一的 pnpm 声明');
const pnpm = manager ? manager.version : pkg.packageManager?.match(/^pnpm@([^+]+)/)?.[1];
const required = { node, pnpm };
if (pkg.engines.git !== undefined) required.git = pkg.engines.git;
for (const [name, range] of Object.entries(required)) {
  if (typeof range !== 'string' || !range.trim() || !semver.validRange(range)) throw Error('无效版本配置 ' + name);
  let actual;
  try {
    actual =
      name === 'node'
        ? process.versions.node
        : execFileSync(name, ['--version'], { encoding: 'utf8', timeout: 10000, shell: process.platform === 'win32' })
            .trim()
            .replace(/^git version /, '');
  } catch {
    actual = '不可用';
  }
  const ok = semver.satisfies(name === 'git' ? semver.coerce(actual) : actual, range);
  console.error(name, actual, '要求', range, ok ? '通过' : '不匹配');
  if (!ok && strict === '1') process.exitCode = 1;
}
