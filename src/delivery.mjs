import { draw } from './openers.mjs';
import { deliveryHistory } from './history.mjs';
import { randomUUID } from 'node:crypto';
import { deletedChat } from './journal.mjs';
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
// A worker can serve several dispatches. Its address and the room are not task IDs.
// Map each progress scope to ALL the terminal message rows needed to retire it.
function conclusions(rows, turns, done) {
  const required = new Map(),
    finals = new Set(),
    scopes = new Map();
  const tails = new Map();
  for (const row of rows) if (row.parent) tails.set(row.parent, row);
  const success = (t) =>
    !t.privateInput && t.owners.size === 1 && t.state === 'completed' && t.outcome === 'success' && !t.workerFailed;
  const collect = (t) => {
    const tail = tails.get(t.id);
    if (tail?.kind !== 'message' || tail.role !== 'assistant' || !tail.id) return;
    finals.add(tail.id);
    return tail.id;
  };
  for (const turn of turns) {
    if (turn.continuation) scopes.set(turn.id, hash(turn.token, turn.dispatches));
  }
  for (const token of new Set(turns.map((t) => t.token))) {
    const chain = turns.filter((t) => t.owners.has(token));
    const root = chain.filter((t) => !t.continuation);
    if (root.length !== 1 || !success(root[0])) continue;
    const complete = done.some((j) => j.token === token);
    const dispatches = new Set(chain.flatMap((t) => [...t.spawned]));
    if (!dispatches.size) {
      if (complete && chain.length === 1) {
        const id = collect(root[0]);
        if (id) required.set(token, [id]);
      }
      continue;
    }
    // Nested work can depend on another dispatch. Require the whole chain there.
    const nested = chain.some((t) => t.continuation && t.spawned.size);
    const all = [];
    for (const dispatch of dispatches) {
      const related = chain.filter((t) => t.dispatches.includes(dispatch));
      const terminal = related.filter((t) => !t.progress);
      if (
        terminal.length !== 1 ||
        terminal[0] !== related.at(-1) ||
        related.some((t) => !success(t) || t.dispatches.length !== 1)
      )
        continue;
      const id = collect(terminal[0]);
      if (!id) continue;
      all.push(id);
      if (!nested) required.set(hash(token, [dispatch]), [id]);
    }
    if (complete && all.length === dispatches.size && chain.every(success)) {
      required.set(token, all);
      if (nested) for (const dispatch of dispatches) required.set(hash(token, [dispatch]), all);
    }
  }
  return { required, finals, scopes };
}

function recoveryText(item) {
  const date = new Date(item.start ?? item.time);
  const stamp = Number.isFinite(date.getTime())
    ? date.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(5, 19)
    : '';
  const type = item.progress ? '进度' : item.conclusion ? '结论' : '回复';
  const source = item.start ? ' 的请求' : ' 入箱';
  return (
    '【补发' +
    type +
    '｜' +
    stamp +
    source +
    ' · ' +
    hash(item.token || item.id).slice(0, 6) +
    (item.scope ? ' / ' + item.scope.slice(0, 6) : '') +
    '】\n' +
    item.text
  );
}

// Keep the evidence on the pending item, even after the job and sent list are released.
function acknowledge(room, item) {
  if (room.jobs.length) room.sent.push(item.id);
  for (const entry of room.outbox || []) {
    if (entry.token === item.token && entry.remaining?.includes(item.id))
      entry.remaining = entry.remaining.filter((id) => id !== item.id);
  }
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
  read = deliveryHistory,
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
      await storage.set(prefix + r.key, JSON.parse(JSON.stringify(r)));
    } catch (error) {
      log('warn', 'storage.room_failed', { room: r.key, pending: r.jobs.length, code: error?.code });
      throw error;
    }
  };
  const decks = new Map();
  const ready = (item) => !item.unknown && !item.inFlight;
  const choice = (r, item) => r.key + ':' + hash(item.id, item.attempts);
  async function cleanup(r, tokens) {
    if (!r.jobs.length && !r.outbox?.length) active.delete(r.key);
    const free = tokens.filter(
      (token) => token && !r.jobs.some((j) => j.token === token) && !r.outbox?.some((i) => i.token === token),
    );
    if (cache && free.length) await cache.release(free).catch(() => errors.set(r.key, '缓存清理失败'));
  }
  async function restore() {
    for (const key of await storage.keys())
      if (key.startsWith(prefix)) {
        let r = await storage.get(key);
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
        if (r.jobs.length || r.outbox?.length) {
          for (const item of r.outbox || []) {
            if (item.inFlight || (r.unknown && item === r.outbox[0])) {
              item.unknown = true;
              item.inFlight = false;
              log('warn', 'outbox.unknown', { room: r.key, token: item.token, attempt: item.attempts });
            }
          }
          delete r.unknown;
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
    const tokens = [...old.jobs, ...(old.outbox || [])].map((x) => x.token);
    await cleanup(next, tokens);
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
    const trace = { message: b.msgid, token: randomUUID() };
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
      const job = { token: trace.token, start };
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
        cache?.pin(job.token);
        const text = await prepare(ws, b, job.token, { cache, log });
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
        const receipt = await send(r.id, text);
        if (receipt?.requestId) job.request = receipt.requestId;
        log(job.request ? 'info' : 'warn', 'agent.submitted', {
          ...trace,
          request: job.request,
          receipt: !!job.request,
          ms: Date.now() - start,
        });
        stage = 'save_receipt';
        await save(r);
      } catch (e) {
        log('error', 'input.failed.' + stage, { ...trace, ms: Date.now() - start, code: e?.code });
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
  async function drain(r, failed, deferProgress = false) {
    while (r.outbox?.length) {
      const available = (x) => ready(x) && (!failed.has(x) || x.remaining?.length === 0);
      // Without a proven conclusion, replay newly recovered rows in their original order.
      const delayed = (x) => x.progress && (x.attempts || (x.recover && x.remaining !== undefined));
      const item = r.outbox.find((x) => available(x) && !delayed(x)) ?? (!deferProgress && r.outbox.find(available));
      if (!item) {
        if (!deferProgress && [...failed].some((x) => r.outbox.includes(x))) throw Error('进度投递失败');
        break;
      }
      if (item.remaining?.length === 0 && delayed(item)) {
        log('info', 'outbox.superseded', { room: r.key, token: item.token });
        if (r.jobs.length) r.sent.push(item.id);
        r.outbox.splice(r.outbox.indexOf(item), 1);
        await save(r);
        await cleanup(r, [item.token]);
        continue;
      }

      if (!alive()) throw Error('连接已失效');
      item.attempts = (item.attempts || 0) + 1;
      item.lastAttempt = Date.now();
      const trace = { token: item.token, room: r.key, attempt: item.attempts };
      log('debug', 'outbox.sending', trace);
      // A legacy full-size chunk may need a second packet after adding the header.
      // Persist the packet count before sending so manual ACK cannot lose the tail.
      const retry = item.attempts > 1 || item.recover;
      const parts = item.text && retry ? split(recoveryText(item)) : [item.text];
      item.parts = parts.length;
      item.inFlight = true;
      try {
        await save(r);
      } catch (e) {
        item.inFlight = false;
        throw e;
      }
      try {
        if (item.text) {
          if (retry) log('info', 'outbox.resending', trace);
          await post(ws, r.target, parts[item.part || 0]);
        } else await upload(ws, r.target, item.token, item.name, item.kind, item.digest);
      } catch (e) {
        item.inFlight = false;
        item.unknown = /ack timeout|cancelled|ECONNRESET|socket hang up/i.test(e?.message || '');
        log('error', item.unknown ? 'outbox.unknown' : 'outbox.failed', {
          ...trace,
          code: e?.code,
          ms: Date.now() - item.lastAttempt,
        });
        if (!item.unknown) {
          if (!item.progress) throw e;
          failed.add(item);
          await save(r);
          continue;
        }
        await save(r);
        log('warn', 'delivery.paused', trace);
        continue;
      }
      if ((item.part || 0) + 1 < item.parts) {
        item.part = (item.part || 0) + 1;
        item.inFlight = false;
        await save(r);
        continue;
      }
      log('info', 'outbox.sent', { ...trace, ms: Date.now() - item.lastAttempt });
      acknowledge(r, item);
      r.outbox.splice(r.outbox.indexOf(item), 1);
      for (const j of r.jobs) if (j.token === item.token) j.notified = true;
      await save(r);
      await cleanup(r, [item.token]);
    }
  }
  async function accept({ kind, token, text, name }) {
    const r = [...active.values()].find((r) => r.jobs.some((j) => j.token === token));
    if (!r || !alive()) return null;
    return serial(r.key, async () => {
      const job = r.jobs.find((j) => j.token === token);
      if (active.get(r.key) !== r || !job || !alive()) return null;
      const time = Date.now();
      let batch;
      if (['text', 'progress'].includes(kind) && typeof text === 'string' && text.trim() && text.length <= 12000) {
        const key = hash(token, text.trim());
        batch = split(text.trim()).map((text, i) => ({
          id: hash(key, 0, i),
          text,
          time,
          token,
          start: job.start,
          progress: kind === 'progress',
        }));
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
    if (
      polling.has(r.key) ||
      !alive() ||
      r.retry > Date.now() ||
      locks.has(r.key) ||
      (!r.jobs.length && !r.outbox?.some(ready))
    )
      return;
    const pending = Promise.withResolvers();
    polling.set(r.key, pending.promise);
    let stage = 'flush';
    try {
      const jobs = [...r.jobs];
      const failed = new Set();
      await drain(r, failed, jobs.length > 0);
      if (!jobs.length) {
        errors.delete(r.key);
        return;
      }
      const trace = { room: r.key, token: jobs[0].token, pending: jobs.length };
      stage = 'history';
      const rows = await read(r.id, r.after, jobs, undefined, undefined, (event) => log('debug', event, trace));
      stage = 'outputs';
      const live = new Set(jobs.map((j) => j.token));
      const parsed = outputs(rows, [...live, ...(r.replayInputs || [])]);
      const { waiting, inline } = parsed;
      const turns = parsed.turns.filter((t) => [...t.owners].some((token) => live.has(token)));
      const result = parsed.result.filter((row) => live.has(row.token));
      for (const token of inline) if (live.has(token)) log('debug', 'input.inline', { room: r.key, token });
      log('debug', 'history.matched', { ...trace, rows: rows.length, turns: turns.length, outputs: result.length });
      for (const job of jobs) {
        if (!waiting.has(job.token)) continue;
        job.delegated = true;
        log('debug', 'delegation.waiting', { room: r.key, token: job.token });
      }
      for (const turn of turns)
        if (turn.continuation)
          log('debug', turn.progress ? 'delegation.progress' : 'delegation.matched', {
            room: r.key,
            token: turn.token,
          });
      const last = turns.at(-1);
      const finished =
        last && turns.every((t) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(t.state));
      // An ordinal before the latest response is not evidence of processing.
      const settled = jobs.filter(({ token }) => {
        const related = turns.filter((t) => t.owners.has(token));
        return (
          related.some((t) => !t.continuation) &&
          related.every((t) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(t.state))
        );
      });
      const done = settled.filter((j) => !waiting.has(j.token));
      for (const job of jobs)
        if (inline.has(job.token) && !done.includes(job))
          log('debug', 'delegation.inline_retained', { room: r.key, token: job.token, pending: waiting.size });
      const { required, finals, scopes } = conclusions(rows, turns, done);
      const proofs = new Map();
      const progressTurns = new Set(turns.filter((t) => t.progress).map((t) => t.id));
      const lastTool = new Map();
      for (const row of rows)
        if (row.parent && ['tool', 'tool-call', 'agent-start'].includes(row.kind))
          lastTool.set(row.parent, row.ordinal);
      const batch = [],
        counts = new Map();
      for (const row of result) {
        const key = hash(row.token, row.text.trim());
        const count = counts.get(key) || 0;
        counts.set(key, count + 1);
        const job = jobs.find((j) => j.token === row.token);
        const conclusion = finals.has(row.id);
        const echo = !count && job.echoes?.includes(hash(row.text.trim()));
        const parts = split(echo ? row.text.trim() : row.text);
        const ids = parts.map((_, i) => hash(key, count, i));
        if (conclusion) proofs.set(row.id, ids);
        if (echo) continue;
        for (const [i, text] of parts.entries()) {
          if (!r.sent.includes(row.id + '-' + i))
            batch.push({
              id: ids[i],
              token: row.token,
              text,
              time: Date.now(),
              start: job.start,
              recover: !!job.recover,
              conclusion,
              scope: scopes.get(row.parent) ?? null,
              progress: !conclusion && (progressTurns.has(row.parent) || lastTool.get(row.parent) > row.ordinal),
            });
        }
      }
      // A missing output directory must not abort an entire room's text batch.
      let scanError;
      for (const job of settled) {
        if (turns.some((t) => t.privateInput && t.owners.has(job.token))) continue;
        let names;
        try {
          names = await files(job.token);
        } catch (error) {
          const missing = error?.code === 'ENOENT';
          log('warn', missing ? 'attachments.missing' : 'attachments.scan_failed', { room: r.key, token: job.token });
          if (!missing) scanError = error || Error('附件扫描失败');
          continue;
        }
        for (const name of names) {
          try {
            const id = job.token + name;
            if (!r.sent.includes(id) && !r.outbox?.some((item) => item.id === id))
              batch.push({
                id,
                kind: 'image',
                token: job.token,
                name,
                time: Date.now(),
                digest: checksum(await attachment(job.token, name, 'image')),
              });
          } catch (error) {
            log('warn', 'attachments.check_failed', { room: r.key, token: job.token });
            scanError = error || Error('附件校验失败');
          }
        }
      }
      if (
        !scanError &&
        finished &&
        !last.privateInput &&
        !waiting.has(last.token) &&
        (last.state !== 'completed' || (!r.sent.length && !batch.length))
      )
        batch.push({
          id: 'notice-' + last.token,
          text: '本轮已结束，未能正常完成回复，请检查 Orca。',
          time: Date.now(),
        });
      await serial(r.key, async () => {
        stage = 'enqueue';
        const progressIds = new Map(batch.filter((x) => x.progress).map((x) => [x.id, x.scope]));
        const finalIds = new Set([...proofs.values()].flat());
        for (const item of [...(r.outbox || []), ...batch]) {
          if (progressIds.has(item.id)) {
            item.progress = true;
            item.scope = progressIds.get(item.id) ?? null;
          }
          if (finalIds.has(item.id)) {
            delete item.remaining;
            item.progress = false;
            item.conclusion = true;
          } else if (item.progress && jobs.some((j) => j.token === item.token)) {
            const evidence = required.get(item.scope || item.token);
            if (evidence?.every((id) => proofs.has(id)))
              item.remaining = evidence.flatMap((id) => proofs.get(id)).filter((id) => !r.sent.includes(id));
            else delete item.remaining;
          }
        }
        for (const job of jobs)
          if (batch.some((x) => x.token === job.token && !r.sent.includes(x.id))) delete job.recover;
        if (batch.length) await enqueue(r, batch);
      });
      stage = 'send';
      await drain(r, failed);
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
        if (r.outbox?.some(ready) || !done.length) return;
        const next = { ...r, jobs: r.jobs.filter((j) => !done.includes(j)), retry: 0, failures: 0 };
        // Reconstruct partially retired shared turns after restart without
        // authorizing tools or replaying output for retired inputs.
        const shared = turns.filter(
          (t) => !t.continuation && t.owners.size > 1 && next.jobs.some((j) => t.owners.has(j.token)),
        );
        next.replayInputs = [...new Set(shared.flatMap((t) => [...t.owners]))].filter(
          (token) => !next.jobs.some((j) => j.token === token),
        );
        if (!next.jobs.length) {
          delete next.after;
          next.sent = [];
        }
        await save(next);
        Object.assign(r, next);
        for (const job of done)
          log('info', 'input.finished', { room: r.key, token: job.token, ms: Date.now() - job.start });
        errors.delete(r.key);
        await cleanup(
          r,
          done.map((j) => j.token),
        );
      });
    } catch (error) {
      if (['history', 'outputs', 'enqueue'].includes(stage)) for (const job of r.jobs) job.recover = true;
      log('warn', 'delivery.failed.' + stage, { room: r.key, token: r.jobs[0]?.token, code: error?.code });
      r.retry = Date.now() + Math.min(60000, 1000 * 2 ** Math.min(6, r.failures || 0));
      r.failures = (r.failures || 0) + 1;
      log('warn', 'delivery.retry', {
        room: r.key,
        token: r.jobs[0]?.token,
        attempt: r.failures,
        delay: r.retry - Date.now(),
      });
      errors.set(r.key, '读取或回传失败，自动重试中');
      await save(r).catch(() => {});
    } finally {
      polling.delete(r.key);
      pending.resolve();
    }
  }
  const requests = 'notify-' + hash(bot.id, account) + '-';
  async function submit(input) {
    if (input?.notify !== true) return accept(input);
    if (!alive() || Object.keys(input).length !== 3) return null;
    const { kind } = input;
    const digest = fingerprint(kind, input);
    const id = randomUUID();
    await storage.set(requests + id, { id, kind, digest, time: Date.now() });
    log('info', 'notify.pending', { token: id });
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
      const next = structuredClone(r);
      if (auto) {
        if (
          !r.automation?.flags.enabled ||
          r.automation.since !== snapshot.automation.since ||
          JSON.stringify(r.automation.flags) !== JSON.stringify(snapshot.automation.flags)
        )
          return;
        next.automation = snapshot.automation;
      }
      next.notified ??= [];
      next.outbox ??= [];
      const added = [];
      for (const e of events) {
        if (next.notified.includes(e.id)) continue;
        next.notified = [...next.notified.slice(-1999), e.id];
        const time = Date.now();
        if (e.text) split(e.text).forEach((text, i) => next.outbox.push({ id: hash(e.id, i), text, time }));
        else {
          cache?.pin(e.token);
          try {
            const digest = await stageNotification(id, e.token, e.name, e.kind);
            next.outbox.push({ id: e.id, token: e.token, kind: e.kind, name: e.name, time, digest });
          } catch (err) {
            await cache?.release([e.token]);
            throw err;
          }
        }
        added.push(e);
      }
      if (!added.length && (!auto || JSON.stringify(r.automation) === JSON.stringify(next.automation))) return;
      try {
        await save(next);
      } catch (error) {
        await cache?.release(added.filter((e) => !e.text).map((e) => e.token));
        throw error;
      }
      Object.assign(r, next);
      if (r.outbox.length) active.set(key, r);
      for (const e of added) log('info', 'notify.' + e.phase, { room: key, token: e.token || e.id });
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
      for (const key of keys.filter((k) => k.startsWith(requests))) {
        const p = await storage.get(key);
        if (!p) continue;
        try {
          if (Date.now() - p.time > 120000) {
            log('warn', 'notify.expired', { token: p.id });
          } else {
            const match = await verify(
              p,
              unique.map((r) => r.id),
            );
            const room = unique.find((r) => r.id === match?.session);
            if (!room) continue;
            const event = {
              id: notificationId(room.id, match.parent, p.digest),
              phase: 'explicit',
              token: p.id,
              kind: p.kind,
            };
            if (p.kind === 'text') event.text = match.text.trim();
            else event.name = match.name;
            await publish(room, [event]);
          }
          await storage.delete(key);
        } catch {
          log('warn', 'notify.check_failed', { token: p.id });
        }
      }
      await Promise.all(
        unique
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
      );
    } finally {
      scanning = false;
    }
  }
  async function groups() {
    const list = [];
    for (const key of await storage.keys())
      if (key.startsWith(prefix)) {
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
    accept,
    unknown: () =>
      [...active.values()].flatMap((r) =>
        (r.outbox || [])
          .filter((item) => item.unknown)
          .map((item) => {
            const value = choice(r, item);
            const type =
              item.remaining?.length === 0
                ? '进度（结论已送出，不再补发）'
                : item.text
                  ? '文字'
                  : item.kind === 'image'
                    ? '图片'
                    : '文件';
            return {
              value,
              label: [r.title, type, new Date(item.lastAttempt || item.time).toLocaleString(), value.slice(-8)].join(
                ' · ',
              ),
            };
          }),
      ),
    resolve: async (value, delivered) => {
      const key = value.split(':')[0];
      return serial(key, async () => {
        const r = active.get(key);
        const index = r?.outbox?.findIndex((item) => item.unknown && choice(r, item) === value);
        if (!(index >= 0) || polling.has(key) || typeof delivered !== 'boolean') throw Error();
        const next = structuredClone(r);
        const item = next.outbox[index];
        if (delivered && (item.part || 0) + 1 < item.parts) {
          item.part = (item.part || 0) + 1;
          item.unknown = false;
          next.retry = 0;
        } else if (delivered) {
          next.outbox.splice(index, 1);
          acknowledge(next, item);
        } else {
          item.recover = true;
          item.unknown = false;
          next.retry = 0;
        }
        await save(next);
        Object.assign(r, next);
        await cleanup(r, [item.token]);
      });
    },
    event: async ({ sessionId }) => {
      if (sessionId) await Promise.all([...active.values()].filter((r) => r.id === sessionId).map(tick));
    },
    flush: () => Promise.all([...active.values()].filter((r) => r.outbox?.some(ready)).map(tick)),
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
          (errors.get(k) || (active.get(k)?.jobs.length ? '处理中' : '待处理')) +
          ' · 回执不明 ' +
          (active.get(k)?.outbox?.filter((item) => item.unknown).length || 0) +
          ' · 待发 ' +
          (active.get(k)?.outbox?.filter(ready).length || 0),
      ),
  };
}
