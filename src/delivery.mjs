import { nameSync } from './names.mjs';
import { waiting } from './waiting.mjs';
import { deletedChat, journal } from './journal.mjs';
import { MissingChat, launchRoom, hash, groupTitle, migratedRoom, ensureRoom, sendNow, route } from './session.mjs';
import { messages, preferences, defaults, validate } from './notifications.mjs';
import { prompt, upload } from './media.mjs';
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
  lookup,
  ws,
  storage,
  cache,
  log = () => {},
  ensure = ensureRoom,
  isDeleted = deletedChat,
  launch = launchRoom,
  send = sendNow,
  read = journal,
  prepare = prompt,
  alive = () => true,
  connected = alive,
  schedule = setTimeout,
}) {
  const locks = new Map(),
    errors = new Map(),
    reading = new Set(),
    dirty = new Set();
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

  const arm = waiting({
    storage,
    serial,
    post: (target, line) => post(ws, target, line),
    read,
    connected,
    log,
    schedule,
  });
  const save = async (room) => {
    if (!alive()) throw Error('连接已失效');
    try {
      await storage.set(prefix + room.key, JSON.parse(JSON.stringify(room)));
    } catch (err) {
      log('warn', 'storage.room_failed', { room: room.key, code: err.code });
      throw err;
    }
  };
  const fresh = (info) => ({ ...info, seen: [], inputs: [], forwarded: [], since: Date.now(), deliveryVersion: 2 });
  async function rooms() {
    const list = [];
    for (const k of await storage.keys()) {
      if (!k.startsWith(prefix)) continue;
      const r = await storage.get(k);
      if (r && k === prefix + r.key) list.push(r);
    }
    return list;
  }
  const syncNames = nameSync({
    lookup,
    rooms,
    serial,
    load: (key) => storage.get(prefix + key),
    save,
    alive,
    log,
    ensure,
    bot,
    valid: (r) => r.key === hash(bot.id, account, r.group ? 'group' : 'single', r.target),
  });
  async function restore() {
    for (const r of await rooms()) {
      if (r.deliveryVersion !== 2) {
        const { key, id, target, title, alias, named, group, seen, rebuilding } = r;
        const next = fresh({ key, id, target, title, alias, named, group, rebuilding });
        next.seen = seen || [];
        if (r.automation?.flags) next.automation = { flags: r.automation.flags, since: next.since };
        await save(next);
        log('info', 'room.migrated', { room: key });
      }
      const current = await storage.get(prefix + r.key);
      const update = migratedRoom(current);
      if (update)
        try {
          await ensure(bot, update, undefined, current.named || current.title);
          await save(update);
        } catch {
          log('warn', 'room.rename_failed', { room: r.key });
        }
    }
    for (const k of await storage.keys())
      if (['call-', 'notify-'].some((pre) => k.startsWith(pre + hash(bot.id, account) + '-'))) await storage.delete(k);
  }
  async function recreate(old, trace) {
    const { key, target, title, alias, seen } = old;
    let confirmed;
    try {
      confirmed = await isDeleted(old.id);
    } catch (error) {
      log('warn', 'session.deletion_check_failed', trace);
      throw error;
    }
    if (confirmed !== true || !alive()) {
      log('warn', 'session.missing_unconfirmed', trace);
      throw Error('无法确认原会话已删除');
    }

    log('info', 'session.deleted_confirmed', trace);
    const next = fresh({ key, target, title, alias, wecomName: old.wecomName, group: true, rebuilding: true });
    next.seen = seen;
    if (old.automation) next.automation = { flags: old.automation.flags, since: next.since };
    await save(next);
    if (!alive()) throw Error('已断开');
    const id = await launch(bot);
    if (!id || id === old.id) throw Error('无效的新会话');
    next.id = id;
    delete next.rebuilding;
    // Persist before rename or submission, even if the CLI fails on the next call.
    await save(next);
    log('info', 'session.recreated', trace);
    return next;
  }

  async function receive(b) {
    const info = route(bot, account, b),
      key = info.key,
      mid = hash(b.msgid),
      start = Date.now();
    const trace = { message: b.msgid, room: key, trace: mid };
    log('info', 'input.received', {
      ...trace,
      group: b.chattype === 'group',
      quoted: !!b.quote,
      image: b.msgtype === 'image',
      video: b.msgtype === 'video',
      mixed: b.msgtype === 'mixed',
    });
    const wait = b.chattype === 'group' ? arm(info, mid, start, prefix) : null;
    return serial(key, async () => {
      let r = (await storage.get(prefix + key)) || fresh(info);
      if (r.seen.includes(mid)) {
        wait?.cancel();
        return log('debug', 'input.duplicate', trace);
      }
      wait?.admit();
      errors.delete(key);
      const priorTitle = r.title;
      const mediaKey = hash(key, b.msgid);
      let stage = 'prepare';
      try {
        cache?.pin(mediaKey);
        const text = await prepare(ws, b, mediaKey, { cache, log });
        stage = 'session';
        log('debug', 'session.ensure', { ...trace, existing: !!r.id });
        if (r.rebuilding) {
          log('warn', 'session.recreate_uncertain', trace);
          throw Error('请核实上次创建会话的结果');
        }
        const bound = r.id;
        if (!r.wecomName && !r.alias && (b.chatname || b.chat_name)) r.title = info.title;
        try {
          await ensure(bot, r, undefined, bound && r.named);
        } catch (error) {
          if (
            !(error instanceof MissingChat) ||
            !bound ||
            bound !== r.id ||
            !r.group ||
            b.chattype !== 'group' ||
            r.target !== info.target ||
            r.key !== key
          )
            throw error;
          r.title = priorTitle;
          stage = 'recreate';
          r = await recreate(r, trace);
          stage = 'rename';
          await ensure(bot, r);
        }
        if (!alive()) throw Error('已断开');
        r.group = b.chattype === 'group';

        r.seen = [...r.seen.slice(-999), mid];
        stage = 'persist';
        await save(r);
        stage = 'send_now';
        log('info', 'agent.send_now', trace);
        const { status, receipt } = await send(r.id, text);
        const operation = receipt?.chat?.operationId;
        if (
          status !== 'accepted' ||
          receipt?.orcaSessionId !== r.id ||
          receipt.chat?.sessionId !== r.id ||
          typeof operation !== 'string' ||
          !operation.trim() ||
          r.inputs?.includes('orca:' + operation)
        )
          throw Error('无法核实宿主回执');
        wait?.bind(r.id, 'orca:' + operation);
        r.inputs = [...(r.inputs || []).slice(-999), 'orca:' + operation];
        await save(r);
        void syncNames(!bound);
        log('info', 'agent.submitted', { ...trace, request: receipt.requestId, receipt: true, ms: Date.now() - start });
      } catch (e) {
        log('error', 'input.failed.' + stage, { ...trace, ms: Date.now() - start, code: e?.code });
        errors.set(key, '输入未确认，请检查 Orca 与媒体权限');
        throw e;
      } finally {
        await cache?.release([mediaKey]).catch(() => log('warn', 'cache.release_failed', trace));
      }
    }).catch((error) => {
      wait?.cancel();
      throw error;
    });
  }
  async function submit(input) {
    if (!alive() || !input || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'kind')) return null;
    validate(input.kind, input);
    log('debug', 'call.accepted');
    return { status: 'pending', acceptedAt: Date.now() };
  }
  async function settings(key, flags) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error();
    return serial(key, async () => {
      const r = await storage.get(prefix + key);
      if (!r?.group || !r.id || !alive()) throw Error();
      if (flags === undefined) return { flags: r.automation?.flags || defaults, group: key };
      flags = preferences(flags);
      const since = flags.enabled && r.automation?.flags.enabled ? r.automation.since : Date.now();
      await save({ ...r, automation: { flags, since } });
      return { flags, group: key, message: '已保存该群定时通知设置。' };
    });
  }
  async function scan(snapshot, unique) {
    const { key, id } = snapshot;
    if (!alive()) return;
    if (reading.has(key)) {
      dirty.add(key);
      return;
    }
    reading.add(key);
    try {
      await serial(key, async () => {
        const r = await storage.get(prefix + key);
        if (!alive() || !id || r?.id !== id || r.target !== snapshot.target || r.rebuilding) return;

        if (!unique || key !== hash(bot.id, account, r.group ? 'group' : 'single', r.target)) {
          log('warn', 'room.ambiguous', { room: key });
          return;
        }
        const rows = await read(id, r.since, r.cursor || 0);
        errors.delete('read:' + key);
        if (!rows.length) return;
        const events = messages(r, rows, log);
        const consumed = new Set(r.forwarded);
        log('debug', 'history.matched', { room: key, rows: rows.length, outputs: events.length });
        for (const e of events) {
          // Explicit deliveries use only the host call identity, never content or filename.
          const marker = hash(id, 'call', e.callId);
          if (consumed.has(marker)) {
            log('debug', 'call.duplicate', { room: key, trace: e.callId });
            continue;
          }
          consumed.add(marker);
          const trace = { room: key, trace: e.callId };
          r.forwarded.push(marker);
          await save(r);
          if (!alive()) return;
          log('info', 'notify.' + e.phase, trace);
          log('debug', 'call.' + e.kind, trace);
          try {
            if (e.text) {
              for (const part of split(e.text)) {
                if (!alive()) throw Error('cancelled');
                await post(ws, r.target, part);
              }
            } else await upload(ws, r.target, 'notify/' + id, e.name, e.kind, e.deadline);
            log('info', 'outbox.sent', trace);
          } catch (err) {
            const unknown = /ack timeout|cancelled|ECONNRESET|socket hang up/i.test(err?.message || '');
            log('warn', unknown ? 'outbox.unknown' : 'outbox.failed', trace);
          }
        }
        // An unsealed journal record can change in place. Advance only
        // across immutable records. Later calls are still consumed immediately.
        const open = rows.find((x) => x.tool && !['completed', 'failed', 'cancelled', 'interrupted'].includes(x.state));
        const cursor = open ? open.ordinal - 1 : rows.at(-1).ordinal;
        if (Number.isSafeInteger(cursor) && cursor > (r.cursor || 0)) {
          r.cursor = cursor;
          await save(r);
        }
      });
    } catch (err) {
      log('warn', 'relay.read_failed', { room: key, code: err?.code });
      errors.set('read:' + key, '读取或存储异常，请检查日志');
    } finally {
      reading.delete(key);
      // A callback may have raced the SQLite snapshot. Coalesce it per room.
      if (dirty.delete(key) && alive()) void poll(id).catch(() => log('warn', 'poll.failed', { room: key }));
    }
  }
  async function poll(sessionId) {
    const list = await rooms();
    const counts = new Map();
    for (const r of list) counts.set(r.id, (counts.get(r.id) || 0) + 1);
    await Promise.all(
      list.filter((r) => r.id && (!sessionId || r.id === sessionId)).map((r) => scan(r, counts.get(r.id) === 1)),
    );
  }
  async function groups() {
    return (await rooms()).filter((r) => r.group).map((r) => ({ label: r.title, value: r.key }));
  }
  async function rename(key, name) {
    if (!/^[0-9a-f]{64}$/.test(key) || typeof name !== 'string' || !name.trim()) throw Error('群名无效');
    return serial(key, async () => {
      const r = await storage.get(prefix + key);
      if (!r?.group || !r.id || !alive()) throw Error('群聊不可用');
      r.alias = name
        .trim()
        .replace(/[\r\n]/g, ' ')
        .slice(0, 70);
      r.title = groupTitle(r.alias, r.target);
      await ensure(bot, r);
      await save(r);
    });
  }

  return {
    async bindings() {
      const all = await rooms();
      return all
        .filter(
          (r) =>
            r.group &&
            !r.rebuilding &&
            r.id &&
            r.key === hash(bot.id, account, 'group', r.target) &&
            all.filter((x) => x.id === r.id).length === 1,
        )
        .map((r) => ({ id: r.id, flags: r.automation?.flags || defaults }));
    },
    submit,
    settings,
    groups,
    rename,
    receive,
    restore,
    syncNames,
    poll,
    event: ({ sessionId }) => (sessionId ? poll(sessionId) : Promise.resolve()),
    status: () => [...errors.values()],
  };
}
