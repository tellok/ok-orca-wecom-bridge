import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, lstat, utimes, realpath, symlink, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mediaCache, MiB, CacheFull } from '../src/cache.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cache-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storage = new Map();
  const create = async () => {
    const id = randomUUID(),
      dir = join(root, id);
    await mkdir(join(dir, 'out'), { recursive: true });
    return { id, dir, file: join(dir, '1.mp4') };
  };
  return { root, storage, create, start: () => mediaCache(root, storage) };
}
test('LRU 优先清理更久未访问的请求，保留最近读过的旧视频', async (t) => {
  const { create, start } = await setup(t),
    cache = await start();
  const a = await create(),
    b = await create();
  for (const f of [a, b]) await writeFile(f.file, Buffer.alloc(600000));
  const frame = b.file + '-frame-01.png';
  await writeFile(frame, Buffer.alloc(10000));
  await writeFile(join(b.dir, 'out', 'summary.pdf'), Buffer.alloc(30000));
  for (const path of [a.dir, b.dir, b.file, frame, join(b.dir, 'out', 'summary.pdf')]) await utimes(path, 100, 100);
  await utimes(a.file, 300, 50);
  const state = await cache.resize(1);
  assert.equal(state.bytes, 600000);
  await assert.rejects(lstat(b.dir), { code: 'ENOENT' });
  assert.equal((await lstat(a.file)).size, 600000);
  assert.equal((await (await start()).stats()).limit, 1);
});
test('并发入库不超限，申请失败不误删其他仍可用的文件', async (t) => {
  const { create, start } = await setup(t),
    cache = await start();
  await cache.resize(1);
  const a = await create(),
    b = await create();
  cache.pin(a.id);
  cache.pin(b.id);
  const results = await Promise.allSettled([a, b].map((f) => cache.write(f.id, f.file, Buffer.alloc(700000))));
  assert.equal(results[0].status, 'fulfilled');
  assert.ok(results[1].reason instanceof CacheFull);
  assert.equal((await cache.stats()).bytes, 700000);
  await cache.release([a.id]);
  await assert.rejects(cache.write(b.id, b.file, Buffer.alloc(MiB + 1)), CacheFull);
  assert.equal((await lstat(a.file)).size, 700000);
  await cache.write(b.id, b.file, Buffer.alloc(MiB));
  assert.equal((await cache.stats()).bytes, MiB);
  await assert.rejects(lstat(a.file), { code: 'ENOENT' });
});
test('重启恢复所有绑定的任务、待发与未知回执保护，释放后才执行缩容', async (t) => {
  const { create, start, storage } = await setup(t);
  const a = await create(),
    b = await create();
  storage.set('room-a', { jobs: [{ token: a.id }] });
  storage.set('room-b', { unknown: true, outbox: [{ token: b.id }] });
  for (const x of [a, b]) await writeFile(x.file, Buffer.alloc(800000));
  const cache = await start();
  const info = await cache.resize(1);
  assert.equal(info.protectedBytes, 1600000);
  const restored = await start();
  assert.equal((await restored.stats()).bytes, 1600000);
  await restored.release([a.id]);
  assert.equal((await restored.stats()).bytes, 800000);
  assert.equal((await lstat(b.file)).size, 800000);
});
test('不删除运行文件、未知文件、链接或越界目标，拒绝非法限额', async (t) => {
  const { root, create, start } = await setup(t);
  const cache = await start(),
    a = await create();
  const external = join(root, 'mcp.mjs');
  await writeFile(external, 'keep');
  await writeFile(join(a.dir, 'manual.txt'), 'keep');
  await symlink(external, join(a.dir, '2.jpg'));
  await writeFile(a.file, Buffer.alloc(2 * MiB));
  await cache.resize(1);
  assert.equal(await readFile(external, 'utf8'), 'keep');
  assert.equal(await readFile(join(a.dir, 'manual.txt'), 'utf8'), 'keep');
  assert.ok((await lstat(join(a.dir, '2.jpg'))).isSymbolicLink());
  for (const n of [0, -1, 1.2, NaN, 102401]) await assert.rejects(cache.resize(n));
  assert.equal((await cache.stats()).limit, 1);
});
