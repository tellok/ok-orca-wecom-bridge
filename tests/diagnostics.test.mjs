import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import manifest from '../orca-plugin.json' with { type: 'json' };
import { diagnostics } from '../src/diagnostics.mjs';
import { observeConnection } from '../src/worker.mjs';
import { bridge } from '../src/delivery.mjs';
import { sendNow } from '../src/session.mjs';
import { accepted } from './receipt.mjs';

const key = 'diagnosticLevel';
function host() {
  const settings = new Map(),
    listeners = new Set();
  const lines = [],
    data = new Map();
  return {
    lines,
    log: (line) => lines.push(JSON.parse(line)),
    settings: {
      get: (k) => settings.get(k),
      async set(k, value) {
        settings.set(k, value);
        await Promise.all([...listeners].map((listener) => listener({ key: k })));
      },
      onDidChange(listener) {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    storage: {
      keys: () => data.keys(),
      delete: (k) => data.delete(k),
      get: (k) => structuredClone(data.get(k)),
      set: (k, v) => data.set(k, structuredClone(v)),
    },
  };
}
test('等级持久化、非法值拒绝与日志故障隔离', async () => {
  const h = host();
  const d = await diagnostics(h);
  assert.equal(d.level, 'info');
  d.log('debug', 'hidden');
  d.log('info', 'visible');
  assert.equal(h.settings.get(key), 'info');
  await h.settings.set(key, 'warn');
  await h.settings.set(key, 'invalid');
  assert.equal(d.level, 'warn');
  await h.settings.set(key, 'warn');
  d.dispose();
  const restored = await diagnostics(h);
  assert.equal(restored.level, 'warn');
  restored.log('info', 'hidden');
  restored.log('warn', 'warning');
  await h.settings.set(key, 'error');
  restored.log('warn', 'hidden');
  restored.log('error', 'failure');
  await h.settings.set(key, 'off');
  restored.log('error', 'hidden');
  assert.deepEqual(
    h.lines.map((l) => l.event),
    ['visible', 'warning', 'failure'],
  );
  await h.settings.set(key, 'debug');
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
  await h.settings.set(key, 'debug');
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
  await h.settings.set(key, 'debug');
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
    prepare: async (_, b, t) => 'private-' + t,
    send: (id, text) =>
      sendNow(id, text, (...args) => {
        calls.push(args);
        return accepted(id, 'u' + calls.length);
      }),
    read: async () => [
      { kind: 'message', id: 'orca:u1', role: 'user', text: calls[0][4], ordinal: 1 },
      { id: 't', kind: 'turn', opener: 'orca:u1', state: 'completed', ordinal: 2 },
      {
        kind: 'tool-call',
        tool: 'wecom_send_text',
        parent: 't',
        ordinal: 3,
        callId: 'private-call',
        state: 'completed',
        observed: Date.now(),
        args: JSON.stringify({ text: 'private-reply' }),
        receipt: JSON.stringify({ status: 'pending', acceptedAt: Date.now() }),
      },
    ],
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
    [true, true],
  );
  assert.notEqual(submitted[0].trace, submitted[1].trace);
  assert.equal(events('history.matched').length, 1);
  assert.equal(events('outbox.unknown')[0].trace, events('notify.explicit')[0].trace);
  assert.equal(events('outbox.unknown').length, 1);
  const log = JSON.stringify(h.lines);
  assert.doesNotMatch(log, /private|ack timeout/);
  assert.ok(!log.includes(calls[0][4].slice(7, 43)));
});

test('原生设置迁移旧等级并保留用户已选的常规等级', async () => {
  const h = host();
  const entry = manifest.contributes.settings.find((s) => s.key === key);
  assert.deepEqual(entry.enum, ['debug', 'info', 'warn', 'error', 'off']);
  assert.ok(manifest.capabilities.some((c) => c.kind === 'settings:own'));
  assert.equal(entry.default, undefined);
  h.storage.set(key, 'debug');
  const d = await diagnostics(h);
  assert.equal(d.level, 'debug');
  assert.equal(h.settings.get(key), 'debug');
  assert.equal(h.storage.get(key), undefined);
  d.dispose();
  await h.settings.set(key, 'info');
  assert.equal(d.level, 'debug');
  h.storage.set(key, 'debug');
  assert.equal((await diagnostics(h)).level, 'info');
});

test('原生等级通知乱序或读取失败时保留最新有效等级', async () => {
  const h = host();
  const d = await diagnostics(h);
  const read = h.settings.get;
  const slow = Promise.withResolvers();
  h.settings.get = () => slow.promise;
  const first = h.settings.set(key, 'debug');
  h.settings.get = read;
  await h.settings.set(key, 'off');
  slow.resolve('debug');
  await first;
  assert.equal(d.level, 'off');
  h.settings.get = () => {
    throw Error('private');
  };
  await h.settings.set(key, 'warn');
  assert.equal(d.level, 'off');
  assert.deepEqual(h.lines, []);
});
