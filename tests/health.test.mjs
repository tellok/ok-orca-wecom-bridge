import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WSClient } from '@wecom/aibot-node-sdk';
import { connectionHealth } from '../src/health.mjs';
import { diagnostics } from '../src/diagnostics.mjs';

async function setup(t, level = 'debug') {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const events = [],
    sent = [];
  const { log } = await diagnostics({
    settings: { get: () => level, onDidChange() {} },
    log: (line) => events.push(JSON.parse(line)),
  });
  const health = connectionHealth(log);
  const client = new WSClient({ botId: 'private-bot', secret: 'private-key', logger: health.logger });
  health.attach(client);
  const m = client.wsManager;
  const socket = (m.ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send: (data) => sent.push(JSON.parse(data)),
    closed: 0,
    terminate() {
      this.closed++;
    },
  }));
  client.emit('connected');
  client.emit('authenticated');
  const tick = (ms) => t.mock.timers.tick(ms);
  const ack = (req_id, errcode = 0) => m.handleFrame({ headers: { req_id }, errcode, errmsg: 'private-key' });
  const timeout = async (count = 1) => {
    const done = Array.from({ length: count }, (_, i) =>
      assert.rejects(m.sendReply('private-' + i, { content: 'private-body' }), /ack timeout/),
    );
    tick(5000);
    await Promise.all(done);
  };
  return { events, client, m, socket, sent, tick, ack, timeout, health };
}
test('回执迟到与后续成功均脱敏且保留连接', async (t) => {
  const { events, m, socket, sent, tick, ack, timeout } = await setup(t);
  await timeout();
  tick(200);
  ack('private-0');
  const next = m.sendReply('private-next', {});
  tick(10);
  ack('private-next');
  await next;
  tick(7000);
  assert.equal(socket.closed, 0);
  assert.equal(sent.length, 3);
  socket.emit('close', 1006, 'https://private-url');
  assert.equal(events.find((e) => e.event === 'sdk.closed').code, 1006);
  assert.deepEqual(
    events.filter((e) => e.event.startsWith('sdk.ack')).map((e) => e.ms),
    [5000, 5200, 10],
  );
  assert.doesNotMatch(JSON.stringify(events), /private|https/);
});
test('并发超时合并探测且第一轮迟到心跳取消断开', async (t) => {
  const { events, socket, sent, tick, ack, timeout } = await setup(t);
  await timeout(2);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].cmd, 'ping');
  tick(3000);
  assert.equal(sent.length, 4);
  ack(sent[2].headers.req_id);
  tick(6000);
  assert.equal(socket.closed, 0);
  assert.ok(events.some((e) => e.event === 'sdk.heartbeat' && e.ms === 3000));
  assert.ok(events.some((e) => e.event === 'sdk.probe.responsive' && e.attempt === 2));
});
test('关闭日志仍在两次无响应后仅终止一次且不重发', async (t) => {
  const { events, socket, sent, tick, ack, timeout } = await setup(t, 'off');
  await timeout();
  ack('ping_unrelated');
  tick(3000);
  tick(2999);
  assert.equal(socket.closed, 0);
  tick(1);
  tick(9000);
  assert.equal(socket.closed, 1);
  assert.deepEqual(
    sent.slice(1).map((f) => f.cmd),
    ['ping', 'ping'],
  );
  assert.deepEqual(events, []);
});
for (const reason of ['主动断开', '冲突', '替换', '掉线']) {
  test(reason + '取消原连接探测', async (t) => {
    const { client, m, health, socket, sent, tick, timeout } = await setup(t);
    await timeout();
    if (reason === '主动断开') health.reset();
    if (reason === '冲突') client.emit('event.disconnected_event');
    if (reason === '替换') m.ws = Object.create(socket);
    if (reason === '掉线') client.emit('disconnected');
    tick(3000);
    tick(3000);
    assert.equal(socket.closed, 0);
    assert.equal(m.ws.closed, 0);
    assert.equal(sent.length, 2);
  });
}
