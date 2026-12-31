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
import { messages } from '../src/notifications.mjs';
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
    finish: (tool = true) => {
      rows = [
        { ...user, id: 'orca:u', text: 'input', ordinal: 1 },
        { kind: 'turn', opener: 'orca:u', id: 't', ordinal: 2, state: 'completed' },
        { ...msg, parent: 't', id: 'a', ordinal: 3 },
        {
          kind: 'tool-call',
          tool: 'wecom_send_text',
          parent: 't',
          ordinal: 4,
          callId: 'call',
          state: 'completed',
          observed: Date.now(),
          args: JSON.stringify({ text: '完成' }),
          receipt: JSON.stringify({ status: 'pending', acceptedAt: Date.now() }),
        },
      ];
      if (!tool) rows.pop();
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
  assert.equal(record.forwarded.length, 1);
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
  for (const tool of tools)
    assert.match(tool.description, /独立续轮.*wecom_send_progress.*最终说明必须用 wecom_send_text/);
  assert.match(
    tools.find((t) => t.name === 'wecom_send_text').description,
    /委派返回.*原发件人提问.*needs-you.*按答复续办/,
  );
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
    assert.deepEqual(Object.keys(res.structuredContent).sort(), ['acceptedAt', 'status']);
  }
  assert.deepEqual(h.sent, []);
});
test('占位文字与其他普通文字均不转发', () => {
  const rows = [
    { ...user, id: 'orca:u', ordinal: 1 },
    { kind: 'turn', opener: 'orca:u', id: 't', ordinal: 2, state: 'completed' },
    ...['Viewed image', '说明 Viewed image', '结论'].map((text, i) => ({
      ...msg,
      id: String(i),
      text,
      parent: 't',
      ordinal: 3 + i,
    })),
  ];
  assert.deepEqual(
    messages({ inputs: ['orca:u'] }, rows).map((x) => x.text),
    [],
  );
});

test('拒绝缺失、跨会话和空操作回执，不按正文猜测来源', async () => {
  for (const ack of [{}, accepted('other', 'u'), accepted('s', ''), { ...accepted('s', 'u'), status: 'failed' }]) {
    const h = harness(),
      r = h.start({ send: async () => ack });
    await assert.rejects(r.receive(b));
    h.finish(false);
    await r.poll();
    assert.deepEqual(h.sent, []);
    assert.match(r.status().join(), /输入未确认/);
    assert.deepEqual(
      r.status().filter((x) => x.includes('处理中')),
      [],
    );
  }
});
