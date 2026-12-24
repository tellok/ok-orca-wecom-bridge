import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import manifest from '../orca-plugin.json' with { type: 'json' };
import { diagnostics } from '../src/diagnostics.mjs';
import { observeConnection } from '../src/worker.mjs';
import { bridge } from '../src/delivery.mjs';
import { sendNow } from '../src/session.mjs';
import { history } from '../src/history.mjs';

function host() {
  const lines = [],
    data = new Map();
  return {
    lines,
    log: (line) => lines.push(JSON.parse(line)),
    storage: { get: (k) => structuredClone(data.get(k)), set: (k, v) => data.set(k, structuredClone(v)) },
  };
}
test('等级持久化、非法值拒绝与日志故障隔离', async () => {
  const h = host();
  const d = await diagnostics(h);
  assert.equal(d.level, 'info');
  d.log('debug', 'hidden');
  d.log('info', 'visible');
  await d.configure('warn');
  assert.ok((await d.configure('invalid')).error);
  const restored = await diagnostics(h);
  assert.equal(restored.level, 'warn');
  restored.log('info', 'hidden');
  restored.log('warn', 'warning');
  await restored.configure('error');
  restored.log('warn', 'hidden');
  restored.log('error', 'failure');
  await restored.configure('off');
  restored.log('error', 'hidden');
  assert.deepEqual(
    h.lines.map((l) => l.event),
    ['visible', 'warning', 'failure'],
  );
  await restored.configure('debug');
  h.log = () => {
    throw Error('unavailable');
  };
  assert.doesNotThrow(() => restored.log('info', 'input.received'));
});
test('常驻声明与连接冲突后的状态和输入过滤', async () => {
  assert.equal(manifest.main, 'worker.mjs');
  assert.ok(manifest.contributes.statusBarItems.some((i) => i.id === 'connection'));
  const h = host(),
    d = await diagnostics(h),
    ws = new EventEmitter(),
    states = [],
    received = [];
  await d.configure('debug');
  ws.disconnect = () => ws.emit('disconnected');
  const current = { ws, router: { poll: async () => {}, receive: async (b) => received.push(b.msgtype) } };
  observeConnection(current, { botId: 'private', alive: () => true, log: d.log, status: (s) => states.push(s) });
  ws.emit('authenticated');
  ws.emit('message', { body: { msgtype: 'video', aibotid: 'other-private' } });
  ws.emit('message', { body: { msgtype: 'private', msgid: 'private' } });
  ws.emit('message', { body: { msgtype: 'video' } });
  ws.emit('disconnected');
  ws.emit('reconnecting', 1);
  ws.emit('authenticated');
  ws.emit('event.disconnected_event');
  ws.emit('authenticated');
  ws.emit('message', { body: { msgtype: 'text' } });
  assert.deepEqual(states, ['在线', '中断', '重连中', '在线', '连接冲突']);
  assert.deepEqual(received, ['video']);
  assert.deepEqual(
    h.lines.filter((l) => l.event.startsWith('input.')).map((l) => l.event),
    ['input.wrong_bot', 'input.unsupported', 'input.inactive'],
  );
  assert.equal(h.lines.find((l) => l.event === 'connection.conflict').level, 'error');
  assert.doesNotMatch(JSON.stringify(h.lines), /private/);
});
test('连续输入即时转交、去重与回执不明可脱敏追踪', async () => {
  const h = host(),
    d = await diagnostics(h),
    calls = [];
  await d.configure('debug');
  const body = {
    chattype: 'group',
    chatid: 'private-room',
    msgid: 'private-first',
    from: { userid: 'private-sender' },
    msgtype: 'text',
  };
  const r = bridge({
    bot: { id: 'private-bot' },
    account: 'private-account',
    storage: h.storage,
    log: d.log,
    ensure: async (_, room) => {
      room.id = 'private-session';
    },
    prepare: async (_, b, t) => '[wecom:' + t + '] ' + b.msgid,
    send: (id, text) =>
      sendNow(id, text, (...args) => {
        calls.push(args);
        return calls.length === 1 ? { requestId: 'private-request' } : {};
      }),
    read: (id, after, jobs, call, _, report) =>
      history(
        id,
        after,
        jobs,
        call,
        async () => [
          { id: 'u', role: 'user', text: calls[0][4], ordinal: 1 },
          { id: 't', kind: 'turn', opener: 'u', state: 'completed', ordinal: 2 },
          { kind: 'message', id: 'm', parent: 't', role: 'assistant', text: 'private-reply', ordinal: 3 },
        ],
        report,
      ),
    files: async () => [],
    ws: {
      sendMessage: async () => {
        throw Error('ack timeout private-url');
      },
    },
  });
  await Promise.all([r.receive(body), r.receive({ ...body, msgid: 'private-second' }), r.receive(body)]);
  await r.poll();
  assert.deepEqual(
    calls.map((a) => [a[2], a.at(-1)]),
    [
      ['private-session', '--now'],
      ['private-session', '--now'],
    ],
  );
  const events = (name) => h.lines.filter((l) => l.event === name);
  assert.equal(events('input.duplicate').length, 1);
  const submitted = events('agent.submitted');
  assert.deepEqual(
    submitted.map((l) => l.receipt),
    [true, false],
  );
  assert.notEqual(submitted[0].trace, submitted[1].trace);
  assert.equal(events('history.fallback.multiple').length, 1);
  assert.equal(events('outbox.unknown')[0].trace, submitted[0].trace);
  assert.equal(events('delivery.paused').length, 1);
  assert.equal(r.unknown().length, 1);
  const log = JSON.stringify(h.lines);
  assert.doesNotMatch(log, /private|ack timeout/);
  assert.ok(!log.includes(calls[0][4].slice(7, 43)));
});
