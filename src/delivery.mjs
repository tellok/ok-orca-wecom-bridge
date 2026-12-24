import { randomUUID } from 'node:crypto';
import { hash, ensureRoom, sendNow, route, journal, outputs } from './session.mjs';
import { images, prompt, upload } from './media.mjs';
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
  ensure = ensureRoom,
  send = sendNow,
  read = journal,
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
  const save = (r) => storage.set(prefix + r.key, structuredClone(r));
  async function restore() {
    for (const key of await storage.keys())
      if (key.startsWith(prefix)) {
        const r = await storage.get(key);
        if (r.jobs.length) active.set(r.key, r);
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
        const text = await prepare(ws, b, job.token);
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
        errors.set(key, '输入未确认，请检查 Orca 与图片权限');
        if (alive()) await post(ws, r.target, '暂时无法确认输入，请检查企微会话桥面板。').catch(() => {});
        throw e;
      }
    });
  }
  async function tick(r) {
    if (polling.has(r.key) || !alive() || r.retry > Date.now() || locks.has(r.key)) return;
    polling.add(r.key);
    try {
      const jobs = [...r.jobs];
      const rows = await read(r.id, r.after);
      const { result, turns } = outputs(
        rows,
        jobs.map((j) => j.token),
      );
      const deliver = async (id, fn) => {
        if (r.sent.includes(id)) return;
        if (!alive()) throw Error('断开');
        await fn();
        r.sent.push(id);
        for (const j of jobs) j.notified = true;
        await save(r);
      };
      for (const row of result) {
        for (const [i, text] of split(row.text).entries())
          await deliver(row.id + '-' + i, () => post(ws, r.target, text));
      }
      const last = turns.at(-1);
      const terminal = ['completed', 'failed', 'cancelled', 'interrupted'];
      if (!last || !turns.every((t) => terminal.includes(t.state))) {
        if (Date.now() - jobs[0].start > 60000 && !last) errors.set(r.key, '未匹配到本轮输入，请核对会话');
        return;
      }
      const end = rows.reduce((n, x) => (x.parent === last.id || x.id === last.id ? Math.max(n, x.ordinal) : n), 0);
      // A new input after the final item may be waiting for its turn to appear.
      const done = jobs.filter((j) =>
        rows.some((x) => x.role === 'user' && x.ordinal <= end && x.text.startsWith('[wecom:' + j.token + ']')),
      );
      for (const j of done) {
        for (const name of await files(j.token))
          await deliver(j.token + name, () => upload(ws, r.target, j.token, name));
      }
      if (last.state !== 'completed' || !r.sent.length)
        await deliver('notice-' + last.id, () => post(ws, r.target, '本轮已结束，未能正常完成回复，请检查 Orca。'));
      await serial(r.key, async () => {
        r.jobs = r.jobs.filter((j) => !done.includes(j));
        if (!r.jobs.length) {
          r.after = end;
          r.sent = [];
        }
        r.retry = 0;
        r.failures = 0;
        await save(r);
        if (!r.jobs.length) active.delete(r.key);
        errors.delete(r.key);
      });
    } catch {
      r.retry = Date.now() + Math.min(60000, 1000 * 2 ** Math.min(6, r.failures || 0));
      r.failures = (r.failures || 0) + 1;
      errors.set(r.key, '读取或回传失败，自动重试中');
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
        (k) => (active.get(k)?.title || k.slice(0, 8)) + ' ' + (errors.get(k) || '处理中'),
      ),
  };
}
