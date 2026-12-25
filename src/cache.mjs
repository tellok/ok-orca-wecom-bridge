import { lstat, mkdir, readdir, realpath, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';

export const MiB = 1024 * 1024;
const key = 'media-cache-limit-mib';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const input = /^\d+\.(png|jpg|webp|gif|mp4|mov|avi|webm)(-frame-\d+\.(jpg|png))?$/;
const output = /^[^.].*\.(png|jpe?g|pdf|txt|md|csv|docx|xlsx|pptx|zip|json)$/i;
export class CacheFull extends Error {}
export function validLimit(n) {
  return Number.isSafeInteger(n) && n >= 1 && n <= 102400;
}
const missing = (e) => {
  if (e.code !== 'ENOENT') throw e;
};
async function directory(path) {
  const s = await lstat(path).catch(missing);
  if (!s) return null;
  if (!s.isDirectory() || (await realpath(path)) !== path) throw Error('不安全的目录');
  return s;
}
// Treat an input and its derived files as one eviction unit. Never recursively delete a tree.
async function inspect(root, taskId) {
  const path = join(root, taskId);
  const dir = await directory(path);
  if (!dir) return;
  const entry = { path, taskId, used: dir.mtimeMs, files: [], size: 0 };
  for (const [folder, allowed] of [
    [path, input],
    [join(path, 'out'), output],
  ]) {
    if (folder !== path && !(await lstat(folder).catch(missing))?.isDirectory()) continue;
    if (!(await directory(folder))) continue;
    for (const f of await readdir(folder, { withFileTypes: true })) {
      if (!f.isFile() || !allowed.test(f.name)) continue;
      const file = join(folder, f.name);
      const s = await lstat(file).catch(missing);
      if (!s?.isFile() || s.nlink !== 1) continue;
      entry.files.push({ file, ino: s.ino });
      entry.size += s.size;
      entry.used = Math.max(entry.used, s.atimeMs, s.mtimeMs);
    }
  }
  return entry;
}
async function evict(entry) {
  for (const { file, ino } of entry.files) {
    if (!(await directory(dirname(file)))) continue;
    const stat = await lstat(file).catch(missing);
    if (stat?.isFile() && stat.ino === ino && stat.nlink === 1) await unlink(file);
  }
  for (const d of [join(entry.path, 'out'), entry.path]) {
    if (!(await lstat(d).catch(missing))?.isDirectory()) continue;
    await rmdir(d).catch((e) => {
      if (!['ENOENT', 'ENOTEMPTY', 'ENOTDIR'].includes(e.code)) throw e;
    });
  }
}
export async function mediaCache(root, storage) {
  const saved = await storage.get(key);
  let limit = validLimit(saved) ? saved : 1024;
  const pinned = new Set();
  // Include inactive bindings, not just the account currently connected.
  for (const id of await storage.keys()) {
    if (!id.startsWith('room-')) continue;
    const room = await storage.get(id);
    for (const item of [...(room?.jobs || []), ...(room?.outbox || [])]) if (item.taskId) pinned.add(item.taskId);
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  await directory(root);
  let tail = Promise.resolve();
  function serial(fn) {
    const task = tail.then(fn);
    tail = task.catch(() => {});
    return task;
  }
  async function scan() {
    const entries = [];
    let bytes = 0,
      protectedBytes = 0;
    await directory(root);
    for (const f of await readdir(root, { withFileTypes: true })) {
      if (!uuid.test(f.name) || !f.isDirectory()) continue;
      const row = await inspect(root, f.name);
      if (!row) continue;
      entries.push(row);
      bytes += row.size;
      if (pinned.has(row.taskId)) protectedBytes += row.size;
    }
    return { entries, bytes, protectedBytes, limit };
  }
  async function trim(extra = 0) {
    const data = await scan();
    const budget = limit * MiB - extra;
    if (extra && data.protectedBytes > budget) throw new CacheFull();
    let changed = false;
    for (const row of data.entries.sort((a, b) => a.used - b.used || a.taskId.localeCompare(b.taskId))) {
      if (pinned.has(row.taskId) || (row.size && data.bytes <= budget)) continue;
      await evict(row);
      data.bytes -= row.size;
      changed = true;
    }
    const result = changed ? await scan() : data;
    if (extra && result.bytes > budget) throw new CacheFull();
    return result;
  }
  await trim();
  return {
    pin(taskId) {
      pinned.add(taskId);
    },
    release(taskIds) {
      return serial(async () => {
        for (const t of taskIds) {
          if (!uuid.test(t)) continue;
          const path = join(root, t);
          if (await directory(path)) {
            const now = new Date();
            await utimes(path, now, now);
          }
          pinned.delete(t);
        }
        return trim();
      });
    },
    write(taskId, path, buffer) {
      return serial(async () => {
        if (
          !uuid.test(taskId) ||
          !pinned.has(taskId) ||
          dirname(path) !== join(root, taskId) ||
          !input.test(path.slice(dirname(path).length + 1)) ||
          !(await directory(dirname(path)))
        )
          throw Error('无效缓存文件');
        await trim(buffer.length);
        await writeFile(path, buffer, { mode: 0o600, flag: 'wx' });
      });
    },
    resize(n) {
      return serial(async () => {
        if (!validLimit(n)) throw Error('无效缓存上限');
        await storage.set(key, n);
        limit = n;
        return trim();
      });
    },
    sweep: () => serial(() => trim()),
    stats: () => serial(scan),
  };
}
