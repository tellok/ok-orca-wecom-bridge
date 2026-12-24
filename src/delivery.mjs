import { history } from './history.mjs';
import { randomUUID } from 'node:crypto';
import { hash, ensureRoom, sendNow, route, outputs } from './session.mjs';
import { images, prompt, upload, attachment, checksum } from './media.mjs';
export function split(text) {
  const result = [];
  let bytes = 0,
    chunk = '';
  for (const ch of text) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > 18000) {
      result.push(chunk);
      chunk = '';
      bytes = 0;
    }
    chunk += ch;
    bytes += n;
  }
  if (chunk) result.push(chunk);
  return result;
}
const post = (ws, target, content) => ws.sendMessage(target, { msgtype: 'markdown', markdown: { content } });
export function bridge({
  bot,
  account,
  ws,
  storage,
  cache,
  ensure = ensureRoom,
  send = sendNow,
  read = history,
  prepare = prompt,
  files = images,
  alive = () => true,
}) {
  const locks = new Map(),
    active = new Map(),
    polling = new Set(),
    errors = new Map();
  const prefix = 'room-' + hash(bot.id, account) + '-';
  function serial(key, fn) {
    const next = (locks.get(key) || Promise.resolve()).catch(() => {}).then(fn);
    locks.set(key, next);
    const release = () => {
      if (locks.get(key) === next) locks.delete(key);
    };
    next.then(release, release);
    return next;
  }
  const save = async (r) => storage.set(prefix + r.key, structuredClone(r));
  async function restore() {
    for (const key of await storage.keys())
      if (key.startsWith(prefix)) {
        const r = await storage.get(key);
        if (r.jobs.length) {
          if (r.outbox?.[0]?.inFlight) r.unknown = true;
          r.retry = 0;
          active.set(r.key, r);
        }
      }
  }
  async function receive(b) {
    const info = route(bot, account, b);
    const key = info.key;
    const mid = hash(b.msgid);
    const start = Date.now();
    return serial(key, async () => {
      const r = active.get(key) || (await storage.get(prefix + key)) || { ...info, jobs: [], seen: [], sent: [] };
      if (r.seen.includes(mid)) return;
      errors.delete(key);
      if (!r.alias && (b.chatname || b.chat_name)) r.title = info.title;
      const job = { token: randomUUID(), start };
      const ack = setTimeout(
        () => {
          if (alive() && !job.notified) post(ws, r.target, '正在处理中，完成后会在这里回复。').catch(() => {});
        },
        Math.max(0, 3000 - (Date.now() - start)),
      );
      ack.unref?.();
      try {
        cache?.pin(job.token);
        const text = await prepare(ws, b, job.token, { cache });
        await ensure(bot, r);
        if (!alive()) throw Error('已断开');
        r.group = b.chattype === 'group';
        r.jobs.push(job);
        r.seen = [...r.seen.slice(-999), mid];
        active.set(key, r);
        await save(r);
        const receipt = await send(r.id, text);
        if (receipt?.requestId) job.request = receipt.requestId;
        await save(r);
      } catch (e) {
        clearTimeout(ack);
        if (cache && !r.jobs.includes(job)) await cache.release([job.token]).catch(() => {});
        errors.set(key, '输入未确认，请检查 Orca 与媒体权限');
        if (alive()) await post(ws, r.target, '暂时无法确认输入，请检查「Orca WeCom Bridge」面板。').catch(() => {});
        throw e;
      }
    });
  }

  // Persist the complete batch before making the first external call.
  async function enqueue(r, batch) {
    r.outbox ??= [];
    const added = batch.filter((x) => !r.sent.includes(x.id) && !r.outbox.some((y) => y.id === x.id));
    r.outbox.push(...added);
    try {
      await save(r);
    } catch (e) {
      r.outbox.splice(r.outbox.length - added.length);
      throw e;
    }
    return added.length;
  }
  async function drain(r) {
    while (r.outbox?.length) {
      const item = r.outbox[0];
      if (!alive()) throw Error('连接已失效');
      item.attempts = (item.attempts || 0) + 1;
      item.lastAttempt = Date.now();
      item.inFlight = true;
      try {
        await save(r);
      } catch (e) {
        item.inFlight = false;
        throw e;
      }
      try {
        if (item.text) await post(ws, r.target, item.text);
        else await upload(ws, r.target, item.token, item.name, item.kind, item.digest);
      } catch (e) {
        if (/ack timeout|cancelled|ECONNRESET|socket hang up/i.test(e?.message || '')) r.unknown = true;
        else item.inFlight = false;
        throw e;
      }
      r.sent.push(item.id);
      r.outbox.shift();
      for (const j of r.jobs) j.notified = true;
      await save(r);
    }
  }
  async function accept({ kind, token, text, name }) {
    const r = [...active.values()].find((r) => r.jobs.some((j) => j.token === token));
    if (!r || !alive()) return null;
    return serial(r.key, async () => {
      const job = r.jobs.find((j) => j.token === token);
      if (!job || !alive()) return null;
      const time = Date.now();
      let batch;
      if (['text', 'progress'].includes(kind) && typeof text === 'string' && text.trim() && text.length <= 12000) {
        const key = hash(token, text.trim());
        batch = split(text.trim()).map((text, i) => ({ id: hash(key, 0, i), text, time, token }));
      } else if (['image', 'file'].includes(kind) && typeof name === 'string' && name.length <= 180) {
        const digest = checksum(await attachment(token, name, kind));
        batch = [{ id: token + name, kind, token, name, digest, time }];
      } else return null;
      const original = job.echoes;
      job.echoes = [...(original || [])];
      if (batch[0].text && !job.echoes.includes(hash(text.trim()))) job.echoes.push(hash(text.trim()));
      let count;
      try {
        count = await enqueue(r, batch);
      } catch (e) {
        job.echoes = original || [];
        throw e;
      }
      return { id: hash(batch[0].id), status: count ? 'queued' : 'duplicate' };
    });
  }
  async function tick(r) {
    if (r.unknown || polling.has(r.key) || !alive() || r.retry > Date.now() || locks.has(r.key) || !r.jobs.length)
      return;
    polling.add(r.key);
    try {
      const jobs = [...r.jobs];
      await drain(r);
      const rows = await read(r.id, r.after, jobs);
      const { result, turns } = outputs(
        rows,
        jobs.map((j) => j.token),
      );
      const last = turns.at(-1);
      const finished =
        last && turns.every((t) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(t.state));
      const end = finished
        ? rows.reduce((n, x) => (x.parent === last.id || x.id === last.id ? Math.max(n, x.ordinal) : n), 0)
        : 0;
      const done = jobs.filter((j) =>
        rows.some((x) => x.role === 'user' && x.ordinal <= end && x.text.startsWith('[wecom:' + j.token + ']')),
      );
      const batch = [],
        counts = new Map();
      for (const row of result) {
        const key = hash(row.token, row.text.trim());
        const count = counts.get(key) || 0;
        counts.set(key, count + 1);
        if (!count && jobs.some((j) => j.token === row.token && j.echoes?.includes(hash(row.text.trim())))) continue;
        for (const [i, text] of split(row.text).entries()) {
          if (!r.sent.includes(row.id + '-' + i))
            batch.push({ id: hash(key, count, i), token: row.token, text, time: Date.now() });
        }
      }
      for (const job of done) {
        for (const name of await files(job.token)) {
          const id = job.token + name;
          if (!r.sent.includes(id))
            batch.push({
              id,
              kind: 'image',
              token: job.token,
              name,
              time: Date.now(),
              digest: checksum(await attachment(job.token, name, 'image')),
            });
        }
      }
      if (finished && (last.state !== 'completed' || (!r.sent.length && !batch.length)))
        batch.push({
          id: 'notice-' + last.token,
          text: '本轮已结束，未能正常完成回复，请检查 Orca。',
          time: Date.now(),
        });
      await serial(r.key, async () => {
        if (batch.length) await enqueue(r, batch);
      });
      await drain(r);
      if (!finished) {
        if (Date.now() - jobs[0].start > 60000 && !last) errors.set(r.key, '未匹配到本轮输入，请核对会话');
        return;
      }
      await serial(r.key, async () => {
        if (r.outbox?.length) return;
        const next = { ...r, jobs: r.jobs.filter((j) => !done.includes(j)), retry: 0, failures: 0 };
        if (!next.jobs.length) {
          delete next.after;
          next.sent = [];
        }
        await save(next);
        Object.assign(r, next);
        if (!r.jobs.length) active.delete(r.key);
        errors.delete(r.key);
        if (cache) await cache.release(done.map((j) => j.token)).catch(() => errors.set(r.key, '缓存清理失败'));
      });
    } catch {
      r.retry = Date.now() + Math.min(60000, 1000 * 2 ** Math.min(6, r.failures || 0));
      r.failures = (r.failures || 0) + 1;
      errors.set(r.key, r.unknown ? '回执不明，请核实后处理' : '读取或回传失败，自动重试中');
      await save(r).catch(() => {});
    } finally {
      polling.delete(r.key);
    }
  }
  async function groups() {
    const list = [];
    for (const key of await storage.keys())
      if (key.startsWith(prefix)) {
        const room = await storage.get(key);
        if (room.group) list.push({ label: room.title + ' · ' + room.target.slice(-4), value: room.key });
      }
    return list;
  }
  async function rename(key, name) {
    if (!/^[0-9a-f]{64}$/.test(key) || typeof name !== 'string' || !name.trim()) throw Error('群名无效');
    return serial(key, async () => {
      const r = active.get(key) || (await storage.get(prefix + key));
      if (!r?.group || !r.id || !alive()) throw Error('群聊不可用');
      r.alias = name
        .trim()
        .replace(/[\r\n]/g, ' ')
        .slice(0, 70);
      r.title = '企业微信-' + r.alias + '-' + r.target.slice(0, 8);
      await ensure(bot, r);
      await save(r);
    });
  }
  return {
    accept,
    unknown: () =>
      [...active.values()]
        .filter((r) => r.unknown)
        .map((r) => ({ value: r.key, label: r.title + ' · ' + r.outbox[0].id.slice(0, 6) })),
    resolve: async (key, delivered) =>
      serial(key, async () => {
        const r = active.get(key);
        if (!r?.unknown || polling.has(key) || typeof delivered !== 'boolean') throw Error();
        const next = structuredClone(r);
        if (delivered) next.sent.push(next.outbox.shift().id);
        else next.outbox[0].inFlight = false;
        next.retry = 0;
        next.unknown = false;
        await save(next);
        Object.assign(r, next);
        errors.delete(key);
      }),
    event: async ({ sessionId }) => {
      if (sessionId) await Promise.all([...active.values()].filter((r) => r.id === sessionId).map(tick));
    },
    flush: () => Promise.all([...active.values()].filter((r) => r.outbox?.length).map(tick)),
    groups,
    rename,
    receive,
    restore,
    poll: () => Promise.all([...active.values()].map(tick)),
    retry: () => {
      for (const r of active.values()) r.retry = 0;
    },
    status: () =>
      [...new Set([...active.keys(), ...errors.keys()])].map(
        (k) =>
          (active.get(k)?.title || k.slice(0, 8)) +
          ' ' +
          (active.get(k)?.unknown ? '回执不明，请核实后处理' : errors.get(k) || '处理中') +
          ' · 待发 ' +
          (active.get(k)?.outbox?.length || 0),
      ),
  };
}
