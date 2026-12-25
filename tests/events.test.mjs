import { accepted } from './receipt.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { bridge } from '../src/delivery.mjs';
import { installMcp, listen } from '../src/ipc.mjs';
import { folder } from '../src/media.mjs';
import { outputs } from '../src/session.mjs';
const user = { kind: 'message', role: 'user', text: '[wecom:one] hello' };
const msg = { kind: 'message', role: 'assistant', text: '完成' };
function harness() {
  const data = new Map(),
    sent = [];
  let fail = false,
    rows = [],
    reads = 0,
    token;
  const start = (overrides = {}) =>
    bridge({
      bot: { id: 'b' },
      account: 'a',
      storage: { keys: () => data.keys(), get: (k) => structuredClone(data.get(k)), set: (k, v) => data.set(k, v) },
      ws: {
        sendMessage: async (target, body) => {
          if (fail) throw Error(fail);
          sent.push([target, body.markdown.content]);
        },
        uploadMedia: async (_, options) => ({ media_id: options.type }),
        sendMediaMessage: async (t, k) => sent.push([t, k]),
      },
      ensure: async (_, r) => {
        r.id = 's';
      },
      prepare: async (_, b, t) => {
        token = t;
        return 'input';
      },
      send: async (id) => accepted(id, 'u'),
      read: async () => {
        reads++;
        return rows;
      },
      files: async () => [],
      ...overrides,
    });
  return {
    start,
    sent,
    data,
    fail: (x) => (fail = x),
    reads: () => reads,
    token: () => token,
    finish: () => {
      rows = [
        { ...user, id: 'orca:u', text: 'input', ordinal: 1 },
        { kind: 'turn', opener: 'orca:u', id: 't', ordinal: 2, state: 'completed' },
        { ...msg, parent: 't', id: 'a', ordinal: 3 },
      ];
    },
  };
}
const b = { from: { userid: 'me' }, msgid: 'm', chattype: 'group', chatid: 'room' };
test('事件只唤醒目标会话，失败不重发', async () => {
  const h = harness(),
    a = h.start();
  await a.receive(b);
  h.finish();
  await a.event({ sessionId: 'foreign' });
  assert.equal(h.reads(), 0);
  h.fail('rejected');
  await a.event({ sessionId: 's' });
  const record = [...h.data.values()][0];
  assert.deepEqual(record.outbox, []);
  const restored = h.start();
  h.fail(false);
  await restored.restore();
  await restored.poll();
  assert.deepEqual(h.sent, []);
});
test('真实 stdio 握手和本机套接字，四种工具、拒绝令牌、群号和路径穿越', async (t) => {
  const h = harness(),
    r = h.start(),
    bot = randomUUID();
  await r.receive(b);
  const token = h.token(),
    out = folder(token);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'report.pdf'), 'test');
  await writeFile(join(out, 'ok.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const close = await listen(bot, r.submit);
  const c = new Client({ name: 'integration', version: '1.0.0' });
  t.after(async () => {
    await c.close();
    close();
    await rm(dirname(out), { recursive: true, force: true });
  });
  const entry = new URL('../worker.mjs', import.meta.url);
  const destination = join(dirname(out), 'tools');
  const script = await installMcp(entry, destination);
  const manifest = JSON.parse(await readFile(new URL('orca-plugin.json', entry), 'utf8'));
  assert.deepEqual(JSON.parse(await readFile(join(destination, 'orca-plugin.json'), 'utf8')), manifest);
  await writeFile(join(destination, 'orca-plugin.json'), '{"version":"0.0.0"}');
  await installMcp(entry, destination);
  await c.connect(new StdioClientTransport({ command: process.execPath, cwd: destination, args: [script, bot] }));
  assert.equal(c.getServerVersion().version, manifest.version);
  const { tools } = await c.listTools();
  assert.equal(tools.length, 4);
  assert.equal(tools.filter((t) => t.name.startsWith('wecom_send_')).length, 4);
  for (const kind of ['text', 'image', 'file']) {
    const args = kind === 'text' ? { text: '主动通知' } : { name: 'report.' + (kind === 'image' ? 'png' : 'pdf') };
    const notify = (extra) => c.callTool({ name: 'wecom_send_' + kind, arguments: { ...args, ...extra } });
    assert.ok((await notify({ token })).isError);
    assert.ok((await notify({ chatid: 'other' })).isError);
    if (kind !== 'text') assert.ok((await notify({ name: '../test' })).isError);
    assert.equal((await notify({})).structuredContent?.status, 'pending');
  }
  for (const tool of tools) assert.ok(tool.outputSchema.properties.status);
  const call = (kind, args) => c.callTool({ name: 'wecom_send_' + kind, arguments: args });
  assert.ok((await call('file', { name: '../test' })).isError);
  assert.ok((await call('text', { token: randomUUID(), text: '禁止' })).isError);
  for (const [kind, args] of [
    ['progress', { text: '开始' }],
    ['image', { name: 'ok.png' }],
    ['file', { name: 'report.pdf' }],
    ['text', { text: '完成' }],
  ]) {
    const res = await call(kind, args);
    assert.equal(res.structuredContent?.status, 'pending', JSON.stringify(res));
    assert.deepEqual(Object.keys(res.structuredContent).sort(), ['id', 'status']);
  }
  assert.deepEqual(h.sent, []);
});
test('文字回执超时不阻塞图片且重启不重投', async (t) => {
  const h = harness(),
    logs = [];
  const r = h.start({ files: undefined, log: (_, ev) => logs.push(ev) });
  await r.receive(b);
  const out = folder(h.token());
  await mkdir(out, { recursive: true });
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  await writeFile(join(out, 'ok.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  h.finish();
  h.fail('ack timeout');
  await r.poll();
  assert.ok(logs.includes('outbox.unknown'));
  h.fail(false);
  const next = h.start();
  await next.restore();
  await next.poll();
  assert.deepEqual(h.sent, [['room', 'image']]);
});
test('只过滤独立的 Viewed image 占位文字', () => {
  const rows = [
    { ...user, id: 'orca:u', ordinal: 1 },
    { kind: 'turn', opener: 'orca:u', id: 't', ordinal: 2, state: 'completed' },
    ...['Viewed image', '说明 Viewed image', '结论'].map((text, i) => ({ ...msg, text, parent: 't', ordinal: 3 + i })),
  ];
  assert.deepEqual(
    outputs(rows, [['orca:u', 'one']]).result.map((x) => x.text),
    ['说明 Viewed image', '结论'],
  );
});

test('重启后真实成品目录缺失仍交付文字并清理任务', async () => {
  const h = harness(),
    logs = [];
  const start = () => h.start({ files: undefined, log: (_, event) => logs.push(event) });
  await start().receive(b);
  h.finish();
  const r = start();
  await r.restore();
  await r.poll();
  await r.poll();
  assert.ok(logs.includes('attachments.missing'));
  assert.deepEqual(h.sent, [['room', '完成']]);
  assert.deepEqual(r.status(), []);
});

test('目录扫描和文件校验依次失败时先交付文字，恢复后不重发', async () => {
  const h = harness(),
    logs = [];
  let step = 0;
  const start = () =>
    h.start({
      files: async () => {
        if (++step === 1) throw Object.assign(Error('private'), { code: 'EACCES' });
        return step === 2 ? ['unavailable.png'] : [];
      },
      log: (_, event) => logs.push(event),
    });
  let r = start();
  await r.receive(b);
  h.finish();
  for (const event of ['attachments.scan_failed', 'attachments.check_failed']) {
    await r.poll();
    assert.ok(logs.includes(event));
    assert.deepEqual(h.sent, [['room', '完成']]);
    r = start();
    await r.restore();
  }
  await r.poll();
  assert.deepEqual(h.sent, [['room', '完成']]);
  assert.deepEqual(r.status(), []);
});

test('拒绝缺失、跨会话和空操作回执，不按正文猜测来源', async () => {
  for (const ack of [{}, accepted('other', 'u'), accepted('s', ''), { ...accepted('s', 'u'), status: 'failed' }]) {
    const h = harness(),
      r = h.start({ send: async () => ack });
    await assert.rejects(r.receive(b));
    h.finish();
    await r.poll();
    assert.equal(h.reads(), 0);
    assert.deepEqual(
      r.status().filter((x) => x.includes('处理中')),
      [],
    );
  }
});
test('旧队列和未确认输入升级只保留绑定及通知开关', async () => {
  const h = harness(),
    logs = [];
  await h.start().receive(b);
  const room = [...h.data.values()][0];
  delete room.deliveryVersion;
  room.automation = { flags: { enabled: true } };
  room.outbox = [{ inFlight: true, text: '旧消息' }, { unknown: true, text: '不明' }, { text: '积压' }];
  const next = h.start({ log: (_, event) => logs.push(event) });
  await next.restore();
  await next.poll();
  const fresh = [...h.data.values()][0];
  assert.deepEqual(fresh.jobs, []);
  assert.deepEqual(fresh.outbox, []);
  assert.equal(fresh.id, room.id);
  assert.deepEqual(fresh.automation, room.automation);
  assert.deepEqual(h.sent, []);
  assert.ok(logs.includes('room.legacy_discarded'));
});
test('手工伪造正文、同轮手工插入及其他会话的输入均不触发自动回传', () => {
  const rows = [
    { ...user, id: 'manual' },
    { kind: 'turn', id: 'm', opener: 'manual', state: 'completed' },
    { ...msg, parent: 'm' },
    { ...user, id: 'orca:u' },
    { kind: 'turn', id: 't', opener: 'orca:u', state: 'completed' },
    { ...user, id: 'extra', parent: 't' },
    { ...msg, parent: 't' },
  ];
  assert.deepEqual(outputs(rows, [['orca:u', 'job']]).result, []);
});

test('长消息首包超时后只发送剩余部分，网络调用前的磁盘快照重启不重复', async () => {
  const h = harness(),
    attempts = [];
  let snapshot;
  const r = h.start({
    read: async () => [
      { role: 'user', id: 'orca:u' },
      { kind: 'turn', opener: 'orca:u', id: 't', state: 'completed' },
      { ...msg, parent: 't', id: 'answer', text: '中'.repeat(6000) + '尾' },
    ],
    ws: {
      sendMessage: async (_, body) => {
        attempts.push(body.markdown.content);
        if (!snapshot) {
          snapshot = structuredClone(h.data);
          throw Error('ack timeout');
        }
      },
    },
  });
  await r.receive(b);
  await r.poll();
  assert.deepEqual(attempts, ['中'.repeat(6000), '尾']);
  h.data.clear();
  for (const [k, v] of snapshot) h.data.set(k, v);
  const next = h.start();
  await next.restore();
  await next.poll();
  assert.deepEqual(h.sent, [['room', '尾']]);
});
test('断电留下无回执输入不能在重启后关联同文手动输入', async () => {
  const h = harness();
  await h.start().receive(b);
  delete [...h.data.values()][0].jobs[0].input;
  h.finish();
  const next = h.start();
  await next.restore();
  await next.poll();
  assert.deepEqual(h.sent, []);
  assert.deepEqual(next.status(), []);
});
