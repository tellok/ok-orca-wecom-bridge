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
import { history, deliveryHistory } from '../src/history.mjs';
import { outputs } from '../src/session.mjs';
const user = { kind: 'message', role: 'user', text: '[wecom:one] hello' };
const msg = { kind: 'message', role: 'assistant', text: '完成' };
const receipt = { status: 'done', turn: 'own', outcome: 'success', requestId: 'r', orcaSessionId: 's' };
const jobs = [{ token: 'one', request: 'r' }];
test('单轮有可靠回执走 CLI，缺失开头、共享、截断、混入其他输入时切换只读补偿', async () => {
  for (const [state, entries, ok] of [
    [receipt, [user, msg], true],
    [receipt, [msg], false],
    [receipt, [user, { ...msg, shortened: true }], false],
    [{ ...receipt, turn: 'shared' }, [user, msg], false],
    [receipt, [user, msg, user, msg], false],
    [{ ...receipt, orcaSessionId: 'another' }, [user, msg], false],
  ]) {
    let used = false;
    const rows = await history(
      's',
      0,
      jobs,
      async (_, action) => (action === 'wait' ? state : { orcaSessionId: 's', state: 'done', entries }),
      async () => {
        used = true;
        return [];
      },
    );
    assert.equal(used, !ok);
    if (ok) assert.equal(outputs(rows, ['one']).result[0].text, '完成');
  }
});
function harness() {
  const data = new Map(),
    sent = [];
  let fail = false,
    rows = [],
    reads = 0,
    token;
  const start = () =>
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
      send: async () => ({ requestId: 'r' }),
      read: async () => {
        reads++;
        return rows;
      },
      files: async () => [],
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
        { ...user, id: 'u', text: '[wecom:' + token + ']', ordinal: 1 },
        { kind: 'turn', opener: 'u', id: 't', ordinal: 2, state: 'completed' },
        { ...msg, parent: 't', id: 'a', ordinal: 3 },
      ];
    },
  };
}
const b = { from: { userid: 'me' }, msgid: 'm', chattype: 'group', chatid: 'room' };
test('事件只唤醒目标会话，重启后不依赖历史即可投递已入箱内容', async () => {
  const h = harness(),
    a = h.start();
  await a.receive(b);
  h.finish();
  await a.event({ sessionId: 'foreign' });
  assert.equal(h.reads(), 0);
  h.fail('rejected');
  await a.event({ sessionId: 's' });
  const record = [...h.data.values()][0];
  assert.equal(record.outbox[0].text, '完成');
  assert.equal(record.outbox[0].attempts, 1);
  const restored = h.start();
  h.fail(false);
  await restored.restore();
  await restored.flush();
  assert.deepEqual(h.sent, [['room', '完成']]);
});
test('真实 stdio 握手和本机套接字，四种工具、过期令牌、路径穿越、正文去重', async (t) => {
  const h = harness(),
    r = h.start(),
    bot = randomUUID();
  await r.receive(b);
  const token = h.token(),
    out = folder(token);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'report.pdf'), 'test');
  await writeFile(join(out, 'ok.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const close = await listen(bot, r.accept);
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
  for (const tool of tools) assert.ok(tool.outputSchema.properties.status);
  const call = (kind, args) => c.callTool({ name: 'wecom_send_' + kind, arguments: { token, ...args } });
  assert.ok((await call('file', { name: '../test' })).isError);
  assert.ok((await call('text', { token: randomUUID(), text: '禁止' })).isError);
  for (const [kind, args] of [
    ['progress', { text: '开始' }],
    ['image', { name: 'ok.png' }],
    ['file', { name: 'report.pdf' }],
    ['text', { text: '完成' }],
  ]) {
    const res = await call(kind, args);
    assert.equal(res.structuredContent?.status, 'queued', JSON.stringify(res));
    assert.equal((await call(kind, args)).structuredContent.status, 'duplicate');
  }
  h.finish();
  await r.poll();
  assert.deepEqual(
    h.sent.map((x) => x[1]),
    ['开始', 'image', 'file', '完成'],
  );
  assert.ok((await call('text', { text: '结束后' })).isError);
});
test('回执超时重启后仍暂停，确认已收到不重发，确认未收到才补发', async () => {
  for (const delivered of [true, false]) {
    const h = harness(),
      r = h.start();
    await r.receive(b);
    h.finish();
    h.fail('Reply ack timeout');
    await r.poll();
    assert.equal(r.unknown().length, 1);
    const next = h.start();
    h.fail(false);
    await next.restore();
    next.retry();
    await next.poll();
    assert.equal(h.sent.length, 0);
    await next.resolve(next.unknown()[0].value, delivered);
    await next.poll();
    assert.equal(h.sent.length, delivered ? 0 : 1);
  }
});

test('命令行显示已完成仍用只读记录核实省略的委派', async () => {
  const journalRows = [{ kind: 'agent-start' }];
  const rows = await deliveryHistory(
    's',
    0,
    jobs,
    async (_, action) => (action === 'wait' ? receipt : { orcaSessionId: 's', state: 'done', entries: [user, msg] }),
    async () => journalRows,
  );
  assert.equal(rows, journalRows);
});
