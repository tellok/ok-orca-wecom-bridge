import { draw } from './openers.mjs';
import { randomUUID } from 'node:crypto';
import { deletedChat, journal } from './journal.mjs';
import {
  MissingChat,
  launchRoom,
  hash,
  groupTitle,
  migratedRoom,
  ensureRoom,
  sendNow,
  route,
  outputs,
} from './session.mjs';
import { collect, proof, preferences, defaults, notificationId, fingerprint } from './notifications.mjs';
import { stageNotification, images, prompt, upload, attachment, checksum } from './media.mjs';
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
  log = () => {},
  ensure = ensureRoom,
  verify = proof,
  collectRuns = collect,
  isDeleted = deletedChat,
  launch = launchRoom,
  send = sendNow,
  read = journal,
  prepare = prompt,
  files = images,
  alive = () => true,
}) {
  const locks = new Map(),
    active = new Map(),
    polling = new Map(),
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
  // The host validates JSON before writing. structuredClone preserves undefined.
  const save = async (r) => {
    try {
      await storage.set(prefix + r.key, JSON.parse(JSON.stringify({ ...r, deliveryVersion: 1 })));
    } catch (error) {
      log('warn', 'storage.room_failed', { room: r.key, pending: r.jobs.length, code: error?.code });
      throw error;
    }
  };
  const decks = new Map();
  async function cleanup(r, taskIds) {
    if (!r.jobs.length && !r.outbox?.length) active.delete(r.key);
    const free = taskIds.filter(
      (taskId) => taskId && !r.jobs.some((j) => j.taskId === taskId) && !r.outbox?.some((i) => i.taskId === taskId),
    );
    if (cache && free.length) await cache.release(free).catch(() => errors.set(r.key, '缓存清理失败'));
  }
  async function restore() {
    for (const key of await storage.keys())
      if (key.startsWith('notify-' + hash(bot.id, account) + '-')) {
        await storage.delete(key);
        log('warn', 'notify.legacy_discarded');
      } else if (key.startsWith(prefix)) {
        let r = await storage.get(key);
        if (r.deliveryVersion !== 1) {
          const pending = r.jobs.length + (r.outbox?.length || 0);
          if (pending) log('warn', 'room.legacy_discarded', { room: r.key, pending });
          Object.assign(r, { jobs: [], outbox: [], sent: [], replayInputs: [], deliveryVersion: 1 });
          delete r.unknown;
          await save(r);
        }
        const update = migratedRoom(r);
        if (update && alive()) {
          try {
            await ensure(bot, update, undefined, r.named || r.title);
            await save(update);
            r = update;
          } catch {
            log('warn', 'room.rename_failed', { room: r.key });
          }
        }
        // A crash before receiving the host acknowledgement cannot establish ownership.
        if (r.jobs.some((j) => !j.input)) {
          log('warn', 'input.unconfirmed', { room: r.key });
          const orphaned = r.jobs.filter((j) => !j.input).map((j) => j.taskId);
          r.jobs = r.jobs.filter((j) => j.input);
          await save(r);
          await cleanup(r, orphaned);
        }
        if (r.jobs.length || r.outbox?.length) {
          log('info', 'room.restored', {
            room: r.key,
            pending: r.jobs.length,
          });
          r.retry = 0;
          await save(r);
          active.set(r.key, r);
        }
      }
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
    const pending = old.jobs.length,
      outputs = old.outbox?.length || 0;
    log('info', 'session.deleted_confirmed', { ...trace, pending, outputs });
    // Never resume old dispatches or replay uncertain deliveries into a new chat.
    if (pending || outputs) await storage.set('retired-' + hash(key, old.id), JSON.parse(JSON.stringify(old)));
    const next = { key, target, title, alias, group: true, seen, jobs: [], sent: [], rebuilding: true };
    if (old.automation)
      next.automation = { flags: old.automation.flags, since: Date.now(), cursor: 0, runs: [], finished: [] };
    await save(next);
    active.delete(key);
    const taskIds = [...old.jobs, ...(old.outbox || [])].map((x) => x.taskId);
    await cleanup(next, taskIds);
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
    const trace = { message: b.msgid, taskId: randomUUID() };
    log('info', 'input.received', {
      ...trace,
      group: b.chattype === 'group',
      quoted: !!b.quote,
      image: b.msgtype === 'image',
      video: b.msgtype === 'video',
      mixed: b.msgtype === 'mixed',
    });
    const info = route(bot, account, b);
    const key = info.key;
    trace.room = key;
    const mid = hash(b.msgid);
    const start = Date.now();
    // Wait outside the lock: a running poll needs the same lock to commit.
    while (polling.has(key)) await polling.get(key);
    return serial(key, async () => {
      let r = active.get(key) || (await storage.get(prefix + key)) || { ...info, jobs: [], seen: [], sent: [] };
      if (r.seen.includes(mid)) return log('debug', 'input.duplicate', trace);
      errors.delete(key);
      const priorTitle = r.title;
      const deckKey = 'ack-' + key;
      if (!decks.has(key)) {
        try {
          decks.set(key, await storage.get(deckKey));
        } catch {
          log('warn', 'progress.load_failed', trace);
        }
      }
      const job = { taskId: trace.taskId, start };
      log('debug', 'input.ready', { ...trace, pending: r.jobs.length, ms: Date.now() - start });
      const ack = setTimeout(
        () => {
          if (!alive() || job.notified) return;
          const { line, state } = draw(decks.get(key));
          decks.set(key, state);
          serial(deckKey, () => storage.set(deckKey, state)).catch(() => log('warn', 'progress.save_failed', trace));
          post(ws, r.target, line).then(
            () => log('debug', 'progress.sent', { ...trace, item: state.last }),
            () => log('warn', 'progress.failed', trace),
          );
        },
        Math.max(0, 3000 - (Date.now() - start)),
      );
      ack.unref?.();
      let stage = 'prepare';
      try {
        cache?.pin(job.taskId);
        const text = await prepare(ws, b, job.taskId, { cache, log });
        stage = 'session';
        log('debug', 'session.ensure', { ...trace, existing: !!r.id });
        if (r.rebuilding) {
          log('warn', 'session.recreate_uncertain', trace);
          throw Error('请核实上次创建会话的结果');
        }
        const bound = r.id;
        if (!r.alias && (b.chatname || b.chat_name)) r.title = info.title;
        try {
          await ensure(bot, r);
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
        r.jobs.push(job);
        r.seen = [...r.seen.slice(-999), mid];
        active.set(key, r);
        stage = 'persist';
        await save(r);
        stage = 'send_now';
        log('info', 'agent.send_now', { ...trace, pending: r.jobs.length, ms: Date.now() - start });
        const { status, receipt } = await send(r.id, text);
        const operation = receipt?.chat?.operationId;
        if (
          status !== 'accepted' ||
          receipt?.orcaSessionId !== r.id ||
          receipt.chat?.sessionId !== r.id ||
          typeof operation !== 'string' ||
          !operation.trim() ||
          r.jobs.some((j) => j.input === 'orca:' + operation)
        )
          throw Error('无法核实宿主回执');
        job.input = 'orca:' + operation;
        job.request = receipt.requestId;
        log('info', 'agent.submitted', {
          ...trace,
          request: job.request,
          receipt: true,
          ms: Date.now() - start,
        });
        stage = 'save_receipt';
        await save(r);
      } catch (e) {
        log('error', 'input.failed.' + stage, { ...trace, ms: Date.now() - start, code: e?.code });
        clearTimeout(ack);
        if (!job.input && r.jobs.includes(job)) {
          r.jobs.splice(r.jobs.indexOf(job), 1);
          await save(r).catch(() => {});
          if (!r.jobs.length && !r.outbox?.length) active.delete(key);
        }
        if (cache && !r.jobs.includes(job)) await cache.release([job.taskId]).catch(() => {});
        errors.set(key, '输入未确认，请检查 Orca 与媒体权限');
        if (alive()) await post(ws, r.target, '暂时无法确认输入，请检查「Orca WeCom Bridge」面板。').catch(() => {});
        throw e;
      }
    });
  }

  // Persist the complete batch before making the first external call.
  // Consume durably before touching the network. Never requeue an ambiguous send.
  async function drain(r) {
    while (r.outbox?.length && alive()) {
      const item = r.outbox.shift();
      const trace = { room: r.key, taskId: item.taskId || item.id };
      try {
        await save(r);
      } catch (error) {
        r.outbox.unshift(item);
        throw error;
      }
      try {
        if (!alive()) throw Error('cancelled');
        if (item.text) await post(ws, r.target, item.text);
        else await upload(ws, r.target, item.taskId, item.name, item.kind, item.digest);
        log('info', 'outbox.sent', trace);
      } catch (error) {
        const unknown = /ack timeout|cancelled|ECONNRESET|socket hang up/i.test(error?.message || '');
        log('warn', unknown ? 'outbox.unknown' : 'outbox.failed', trace);
      }
      await cleanup(r, item.text ? [] : [item.taskId]);
    }
  }
  async function tick(r) {
    if (
      polling.has(r.key) ||
      !alive() ||
      r.retry > Date.now() ||
      locks.has(r.key) ||
      (!r.jobs.length && !r.outbox?.length)
    )
      return;
    const pending = Promise.withResolvers();
    polling.set(r.key, pending.promise);
    let stage = 'flush';
    try {
      const jobs = [...r.jobs];
      await drain(r);
      if (!jobs.length) {
        errors.delete(r.key);
        return;
      }
      const trace = { room: r.key, taskId: jobs[0].taskId, pending: jobs.length };
      stage = 'history';
      const rows = await read(r.id, r.after);
      stage = 'outputs';
      const live = new Set(jobs.map((j) => j.taskId));
      const inputs = new Map([...(r.replayInputs || []), ...jobs.map((j) => [j.input, j.taskId])]);
      const parsed = outputs(rows, inputs);
      const { waiting, inline } = parsed;
      const turns = parsed.turns.filter((t) => [...t.owners].some((taskId) => live.has(taskId)));
      const result = parsed.result.filter((row) => live.has(row.taskId));
      for (const taskId of inline) if (live.has(taskId)) log('debug', 'input.inline', { room: r.key, taskId });
      log('debug', 'history.matched', { ...trace, rows: rows.length, turns: turns.length, outputs: result.length });
      for (const job of jobs) {
        if (!waiting.has(job.taskId)) continue;
        job.delegated = true;
        log('debug', 'delegation.waiting', { room: r.key, taskId: job.taskId });
      }
      for (const turn of turns)
        if (turn.continuation)
          log('debug', turn.progress ? 'delegation.progress' : 'delegation.matched', {
            room: r.key,
            taskId: turn.taskId,
          });
      const last = turns.at(-1);
      const finished =
        last && turns.every((t) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(t.state));
      // An ordinal before the latest response is not evidence of processing.
      const settled = jobs.filter(({ taskId }) => {
        const related = turns.filter((t) => t.owners.has(taskId));
        return (
          related.some((t) => !t.continuation) &&
          related.every((t) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(t.state))
        );
      });
      const done = settled.filter((j) => !waiting.has(j.taskId));
      for (const job of jobs)
        if (inline.has(job.taskId) && !done.includes(job))
          log('debug', 'delegation.inline_retained', { room: r.key, taskId: job.taskId, pending: waiting.size });
      const batch = [];
      const notified = new Set(r.notified);
      const scopeFor = (job, parent) =>
        inline.has(job.taskId) && !turns.find((t) => t.id === parent)?.continuation ? hash(parent, job.input) : parent;
      let matched = false;
      for (const row of result) {
        const owner = jobs.find((j) => j.taskId === row.taskId);
        const scope = scopeFor(owner, row.parent);
        const echo = notificationId(r.id, scope, hash('text', row.text.trim()));
        const id = hash(row.taskId, row.id);
        if (r.sent.includes(id)) continue;
        if (notified.has(echo)) {
          log('debug', 'outbox.duplicate', { room: r.key, taskId: row.taskId });
          continue;
        }
        notified.add(echo);
        batch.push({ id, taskId: row.taskId, text: row.text });
      }
      // A missing output directory must not abort an entire room's text batch.
      let scanError;
      for (const job of done) {
        if (turns.some((t) => t.privateInput && t.owners.has(job.taskId))) continue;
        let names;
        try {
          names = await files(job.taskId);
        } catch (error) {
          const missing = error?.code === 'ENOENT';
          log('warn', missing ? 'attachments.missing' : 'attachments.scan_failed', { room: r.key, taskId: job.taskId });
          if (!missing) scanError = error || Error('附件扫描失败');
          continue;
        }
        for (const name of names) {
          try {
            const id = job.taskId + name;
            if (r.sent.includes(id)) continue;
            const turn = turns.find((t) => !t.continuation && t.owners.has(job.taskId));
            const echo = notificationId(r.id, scopeFor(job, turn.id), hash('image', name));
            if (notified.has(echo)) {
              matched = true;
              log('debug', 'outbox.duplicate', { room: r.key, taskId: job.taskId });
              continue;
            }
            const digest = checksum(await attachment(job.taskId, name, 'image'));
            notified.add(echo);
            batch.push({ id, kind: 'image', taskId: job.taskId, name, digest });
          } catch (error) {
            log('warn', 'attachments.check_failed', { room: r.key, taskId: job.taskId });
            scanError = error || Error('附件校验失败');
          }
        }
      }
      if (
        !scanError &&
        finished &&
        !last.privateInput &&
        !waiting.has(last.taskId) &&
        (last.state !== 'completed' ||
          (!r.sent.length && !batch.length && !matched && !result.length && !jobs.some((j) => j.notified)))
      )
        batch.push({
          id: 'notice-' + last.taskId,
          text: '本轮已结束，未能正常完成回复，请检查 Orca。',
          time: Date.now(),
        });
      await serial(r.key, async () => {
        stage = 'enqueue';
        const next = { ...r, outbox: [...(r.outbox || [])], sent: [...r.sent], notified: [...notified].slice(-2000) };
        for (const item of batch) {
          if (next.sent.includes(item.id)) continue;
          next.sent.push(item.id);
          if (item.text)
            split(item.text).forEach((text, i) => next.outbox.push({ ...item, id: hash(item.id, i), text }));
          else next.outbox.push(item);
        }
        if (next.sent.length !== r.sent.length) {
          await save(next);
          Object.assign(r, next);
          for (const job of jobs) if (batch.some((item) => item.taskId === job.taskId)) job.notified = true;
        }
      });
      stage = 'send';
      await drain(r);
      if (scanError) {
        stage = 'attachments';
        throw scanError;
      }
      stage = 'finish';
      if (!finished && !done.length) {
        if (Date.now() - jobs[0].start > 60000 && !last) {
          if (!errors.has(r.key)) log('warn', 'history.unmatched', trace);
          errors.set(r.key, '未匹配到本轮输入，请核对会话');
        }
        return;
      }
      await serial(r.key, async () => {
        if (r.outbox?.length || !done.length) return;
        const next = { ...r, jobs: r.jobs.filter((j) => !done.includes(j)), retry: 0, failures: 0 };
        // Reconstruct partially retired shared turns after restart without
        // authorizing tools or replaying output for retired inputs.
        const shared = turns.filter(
          (t) => !t.continuation && t.owners.size > 1 && next.jobs.some((j) => t.owners.has(j.taskId)),
        );
        next.replayInputs = [...inputs].filter(
          ([, t]) => shared.some((turn) => turn.owners.has(t)) && !next.jobs.some((j) => j.taskId === t),
        );
        if (!next.jobs.length) {
          delete next.after;
          next.sent = [];
        }
        await save(next);
        Object.assign(r, next);
        for (const job of done)
          log('info', 'input.finished', { room: r.key, taskId: job.taskId, ms: Date.now() - job.start });
        for (const job of done) job.notified = true;
        errors.delete(r.key);
        await cleanup(
          r,
          done.map((j) => j.taskId),
        );
      });
    } catch (error) {
      log('warn', 'delivery.failed.' + stage, { room: r.key, taskId: r.jobs[0]?.taskId, code: error?.code });
      r.retry = Date.now() + Math.min(60000, 1000 * 2 ** Math.min(6, r.failures || 0));
      r.failures = (r.failures || 0) + 1;
      log('warn', 'delivery.retry', {
        room: r.key,
        taskId: r.jobs[0]?.taskId,
        attempt: r.failures,
        delay: r.retry - Date.now(),
      });
      errors.set(r.key, '读取或存储异常，稍后重新检查');
      await save(r).catch(() => {});
    } finally {
      polling.delete(r.key);
      pending.resolve();
    }
  }
  const requests = 'call-' + hash(bot.id, account) + '-';
  async function submit(input) {
    if (!alive() || !input || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'kind')) return null;
    const { kind } = input;
    const digest = fingerprint(kind, input);
    const id = randomUUID();
    await storage.set(requests + id, { id, kind, digest, time: Date.now() });
    log('info', 'notify.pending', { taskId: id });
    return { id, status: 'pending' };
  }
  async function settings(key, flags) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error();
    while (polling.has(key)) await polling.get(key);
    return serial(key, async () => {
      const r = active.get(key) || (await storage.get(prefix + key));
      if (!r?.group || !r.id || !alive()) throw Error();
      if (flags === undefined) return { flags: r.automation?.flags || defaults, group: key };
      flags = preferences(flags);
      const automation =
        flags.enabled && r.automation?.flags.enabled
          ? { ...r.automation, flags }
          : { flags, since: Date.now(), cursor: 0, runs: [], finished: [] };
      await save({ ...r, automation });
      r.automation = automation;
      return { flags, group: key, message: '已保存该群定时通知设置。' };
    });
  }
  // Commit deduplication, run cursor and outbox together. No synthetic user input.
  async function publish(snapshot, events, auto = false) {
    const { key, id } = snapshot;
    while (polling.has(key)) await polling.get(key);
    return serial(key, async () => {
      const r = active.get(key) || (await storage.get(prefix + key));
      if (!alive() || !r?.group || r.id !== id || r.key !== key || r.target !== snapshot.target) throw Error();
      const next = { ...r, outbox: [...(r.outbox || [])], notified: [...(r.notified || [])] };
      if (auto) {
        if (
          !r.automation?.flags.enabled ||
          r.automation.since !== snapshot.automation.since ||
          JSON.stringify(r.automation.flags) !== JSON.stringify(snapshot.automation.flags)
        )
          return;
        next.automation = snapshot.automation;
      }

      const added = [];
      for (const e of events) {
        if (next.notified.includes(e.id)) {
          log('debug', 'notify.duplicate', { room: key, taskId: e.id });
          continue;
        }
        next.notified = [...next.notified.slice(-1999), e.id];
        const time = Date.now();
        if (e.text)
          split(e.text).forEach((text, i) =>
            next.outbox.push({ id: hash(e.id, i), taskId: e.taskId || e.id, text, time }),
          );
        else {
          cache?.pin(e.taskId);
          try {
            const digest = await stageNotification(id, e.taskId, e.name, e.kind, e.time);
            next.outbox.push({ id: e.id, taskId: e.taskId, kind: e.kind, name: e.name, time, digest });
          } catch (err) {
            await cache?.release([e.taskId]);
            throw err;
          }
        }
        added.push(e);
      }
      if (!added.length && (!auto || JSON.stringify(r.automation) === JSON.stringify(next.automation))) return;
      try {
        await save(next);
      } catch (error) {
        await cache?.release(added.filter((e) => !e.text).map((e) => e.taskId));
        throw error;
      }
      Object.assign(r, next);
      if (r.outbox.length) active.set(key, r);
      for (const e of added) log('info', 'notify.' + e.phase, { room: key, taskId: e.taskId || e.id });
    });
  }
  let scanning = false;
  async function scan() {
    if (scanning || !alive()) return;
    scanning = true;
    try {
      const keys = [...(await storage.keys())];
      const rooms = [];
      for (const key of keys.filter((k) => k.startsWith(prefix))) {
        const room = await storage.get(key);
        if (
          room?.group &&
          room.id &&
          key === prefix + room.key &&
          room.key === hash(bot.id, account, 'group', room.target)
        )
          rooms.push(room);
      }
      const unique = rooms.filter((r) => rooms.filter((x) => x.id === r.id).length === 1);
      // Read proofs in order, but let unrelated rooms commit independently.
      const publications = [];
      for (const key of keys.filter((k) => k.startsWith(requests))) {
        const p = await storage.get(key);
        if (!p) continue;
        try {
          if (Date.now() - p.time > 120000) {
            log('warn', 'notify.expired', { taskId: p.id });
          } else {
            const match = await verify(
              p,
              unique.map((r) => r.id),
            );
            const room = unique.find((r) => r.id === match?.session);
            if (!room) continue;
            const event = {
              id: notificationId(room.id, match.inline ? hash(match.parent, match.inline) : match.parent, p.digest),
              phase: 'explicit',
              taskId: p.id,
              kind: p.kind,
              time: p.time,
            };
            if (['text', 'progress'].includes(p.kind)) event.text = match.text.trim();
            else event.name = match.name;
            publications.push(
              publish(room, [event])
                .then(() => storage.delete(key))
                .catch(() => log('warn', 'notify.publish_failed', { taskId: p.id })),
            );
            continue;
          }
          await storage.delete(key);
        } catch {
          log('warn', 'notify.check_failed', { taskId: p.id });
        }
      }
      await Promise.all([
        ...publications,
        ...unique
          .filter((r) => r.automation?.flags.enabled)
          .map(async (room) => {
            try {
              const before = JSON.stringify(room.automation);
              const events = await collectRuns(room);
              if (events.length || before !== JSON.stringify(room.automation)) await publish(room, events, true);
            } catch {
              log('warn', 'notify.schedule_failed', { room: room.key });
            }
          }),
      ]);
    } finally {
      scanning = false;
    }
  }
  async function groups() {
    const list = [];
    for (const key of await storage.keys())
      if (key.startsWith('notify-' + hash(bot.id, account) + '-')) {
        await storage.delete(key);
        log('warn', 'notify.legacy_discarded');
      } else if (key.startsWith(prefix)) {
        const room = await storage.get(key);
        if (room.group) list.push({ label: room.title, value: room.key });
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
      r.title = groupTitle(r.alias, r.target);
      await ensure(bot, r);
      await save(r);
    });
  }
  return {
    submit,
    settings,
    scan,
    event: async ({ sessionId }) => {
      if (sessionId) await Promise.all([...active.values()].filter((r) => r.id === sessionId).map(tick));
    },
    flush: () => Promise.all([...active.values()].filter((r) => r.outbox?.length).map(tick)),
    groups,
    rename,
    receive,
    restore,
    poll: () => Promise.all([...active.values()].map(tick)),
    status: () =>
      [...new Set([...active.keys(), ...errors.keys()])].map(
        (k) =>
          (active.get(k)?.title || k.slice(0, 8)) +
          ' ' +
          (errors.get(k) || (active.get(k)?.jobs.length ? '处理中' : '待处理')) +
          ' · 待发 ' +
          (active.get(k)?.outbox?.length || 0),
      ),
  };
}
