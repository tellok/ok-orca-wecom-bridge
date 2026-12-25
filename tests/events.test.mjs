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
      send: async () => ({ requestId: 'r' }),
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
  assert.deepEqual(
    h.sent.map(([target]) => target),
    ['room'],
  );
  assert.match(h.sent[0][1], /^【补发回复｜[0-9: -]+ 的请求 · [a-f0-9]{6}】\n完成$/);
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
  assert.equal(tools.length, 7);
  assert.equal(tools.filter((t) => t.name.startsWith('wecom_send_')).length, 4);
  for (const kind of ['text', 'image', 'file']) {
    const args = kind === 'text' ? { text: '主动通知' } : { name: 'report.' + (kind === 'image' ? 'png' : 'pdf') };
    const notify = (extra) => c.callTool({ name: 'wecom_notify_' + kind, arguments: { ...args, ...extra } });
    assert.ok((await notify({ token })).isError);
    assert.ok((await notify({ chatid: 'other' })).isError);
    if (kind !== 'text') assert.ok((await notify({ name: '../test' })).isError);
    assert.equal((await notify({})).structuredContent?.status, 'pending');
  }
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

test('旧版未知队首与崩溃中项分别隔离，图片和新输入仍投递，重启后按项核实', async (t) => {
  const h = harness(),
    r = h.start();
  await r.receive(b);
  const token = h.token(),
    out = folder(token);
  await mkdir(out, { recursive: true });
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  await writeFile(join(out, 'ok.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  for (const text of ['进度一', '进度二']) await r.accept({ token, kind: 'progress', text });
  await r.accept({ token, kind: 'image', name: 'ok.png' });
  const record = [...h.data.values()][0];
  record.unknown = true;
  record.outbox[1].inFlight = true;
  h.finish();
  const a = h.start();
  await a.restore();
  await a.poll();
  assert.deepEqual(h.sent, [
    ['room', 'image'],
    ['room', '完成'],
  ]);
  const [first, second] = a.unknown();
  assert.notEqual(first.value, second.value);
  const next = h.start();
  await next.restore();
  await next.receive({ ...b, msgid: 'new' });
  h.finish();
  await next.poll();
  assert.equal(h.sent.length, 3);
  await next.resolve(second.value, false);
  h.fail('ack timeout');
  await next.poll();
  assert.equal(next.unknown().length, 2);
  await assert.rejects(next.resolve(second.value, true));
  await next.resolve(first.value, true);
  h.fail(false);
  await next.resolve(next.unknown()[0].value, false);
  await next.flush();
  assert.deepEqual(h.sent.slice(2, 3), [['room', '完成']]);
  assert.equal(h.sent.length, 4);
  assert.equal(h.sent[3][0], 'room');
  assert.match(h.sent[3][1], /^【补发进度｜[0-9: -]+ 的请求 · [a-f0-9]{6}】\n进度二$/);
  assert.deepEqual(next.unknown(), []);
});

test('同批文字回执超时只隔离该条，后续图片继续发送', async (t) => {
  const h = harness(),
    r = h.start();
  await r.receive(b);
  const token = h.token(),
    out = folder(token);
  await mkdir(out, { recursive: true });
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  await writeFile(join(out, 'ok.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  await r.accept({ token, kind: 'progress', text: '正在处理' });
  await r.accept({ token, kind: 'image', name: 'ok.png' });
  h.fail('ack timeout');
  await r.poll();
  assert.deepEqual(h.sent, [['room', 'image']]);
  assert.equal(r.unknown().length, 1);
  h.fail(false);
  h.finish();
  await r.poll();
  assert.deepEqual(h.sent.slice(1), [['room', '完成']]);
  assert.equal(r.unknown().length, 1);
});

test('只过滤独立的 Viewed image 占位文字', () => {
  const rows = [
    { ...user, id: 'u', ordinal: 1 },
    { kind: 'turn', opener: 'u', id: 't', ordinal: 2, state: 'completed' },
    ...['Viewed image', '说明 Viewed image', '结论'].map((text, i) => ({ ...msg, text, parent: 't', ordinal: 3 + i })),
  ];
  assert.deepEqual(
    outputs(rows, ['one']).result.map((x) => x.text),
    ['说明 Viewed image', '结论'],
  );
});

test('图片回执不明时不重读已变更的图片，文字照发且核实后才解除保护', async (t) => {
  const h = harness(),
    released = [];
  const r = h.start({
    cache: { pin() {}, release: async (tokens) => released.push(...tokens) },
    files: async () => ['ok.png'],
    ws: {
      uploadMedia: async () => ({ media_id: 'id' }),
      sendMediaMessage: async () => {
        throw Error('ack timeout');
      },
      sendMessage: async (_, body) => h.sent.push(body.markdown.content),
    },
  });
  await r.receive(b);
  const token = h.token(),
    out = folder(token);
  await mkdir(out, { recursive: true });
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  const file = join(out, 'ok.png');
  await writeFile(file, Buffer.from('89504e470d0a1a0a', 'hex'));
  await r.accept({ token, kind: 'image', name: 'ok.png' });
  await r.flush();
  await writeFile(file, 'changed');
  h.finish();
  await r.poll();
  assert.deepEqual(h.sent, ['完成']);
  assert.deepEqual(released, []);
  await r.resolve(r.unknown()[0].value, true);
  assert.deepEqual(released, [token]);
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

function replay(h, ws, { outcome = 'success', text = '仍在路上', waiting = false } = {}) {
  return h.start({
    ws,
    read: async () => [
      { ...user, id: 'u', ordinal: 1, text: '[wecom:' + h.token() + ']' },
      { kind: 'turn', opener: 'u', id: 't', ordinal: 2, state: 'completed', outcome },
      { ...msg, parent: 't', id: 'p', ordinal: 3, text: '已经完成' },
      { kind: 'tool-call', parent: 't', ordinal: 4 },
      ...(waiting
        ? [
            {
              kind: 'agent-start',
              parent: 't',
              ordinal: 5,
              dispatch: 'x',
              worker: { address: 'w', orcaSessionId: 's2' },
            },
          ]
        : []),
      { ...msg, parent: 't', id: 'z', ordinal: 6, text },
    ],
  });
}

test('同任务成功结论跨重启阻止旧进度补发，正文措辞不参与判断', async () => {
  const h = harness(),
    sent = [];
  const ws = {
    sendMessage: async (_, m) => {
      if (m.markdown.content === '已经完成') throw Error('ack timeout');
      sent.push(m.markdown.content);
    },
  };
  const r = replay(h, ws);
  await r.receive(b);
  await r.poll();
  const restored = h.start();
  await restored.restore();
  assert.match(restored.unknown()[0].label, /不再补发/);
  await restored.resolve(restored.unknown()[0].value, false);
  await restored.poll();
  await restored.poll();
  assert.deepEqual(sent, ['仍在路上']);
  assert.deepEqual(restored.status(), []);
});

test('明确失败的进度不阻塞同批结论，成功后跳过重试', async () => {
  const h = harness(),
    sent = [];
  const ws = {
    sendMessage: async (_, m) => {
      sent.push(m.markdown.content);
      if (m.markdown.content === '已经完成') throw Error('rejected');
    },
  };
  const r = replay(h, ws);
  await r.receive(b);
  await r.poll();
  r.retry();
  await r.poll();
  await r.poll();
  assert.deepEqual(sent, ['已经完成', '仍在路上']);
  assert.deepEqual(r.status(), []);
});

for (const [title, options] of [
  ['结论末段回执不明', { text: 'a'.repeat(18000) + '尾' }],
  ['委派未结束', { waiting: true }],
  ['任务未成功', { outcome: 'failed' }],
]) {
  test(title + '仍允许核实后补发进度', async () => {
    const h = harness(),
      sent = [];
    const ws = {
      sendMessage: async (_, m) => {
        const t = m.markdown.content;
        if (['已经完成', '尾'].includes(t)) throw Error('ack timeout');
        sent.push(t);
      },
    };
    const r = replay(h, ws, options);
    await r.receive(b);
    await r.poll();
    await r.resolve(r.unknown()[0].value, false);
    await r.poll();
    await r.poll();
    assert.equal(sent.length, 2);
    assert.match(sent[1], /^【补发进度｜[^】]+】\n已经完成$/);
  });
}

test('长结论首包人工确认后只发剩余正文，全部确认才跳过进度', async () => {
  const h = harness(),
    sent = [],
    text = '文'.repeat(6000);
  const ws = {
    sendMessage: async (_, m) => {
      const t = m.markdown.content;
      sent.push(t);
      if (sent.length <= 3) throw Error('ack timeout');
    },
  };
  const r = replay(h, ws, { text });
  await r.receive(b);
  await r.poll();
  await r.resolve(r.unknown()[1].value, false);
  await r.poll();
  assert.match(sent[2], /^【补发结论｜/);
  assert.doesNotMatch(r.unknown()[0].label, /不再补发/);
  await r.resolve(r.unknown()[1].value, true);
  await r.poll();
  await r.resolve(r.unknown()[0].value, false);
  await r.poll();
  assert.equal(sent.length, 4);
  assert.equal(sent.slice(2).join('').split('\n')[1], text);
  assert.ok(sent.every((t) => Buffer.byteLength(t) <= 18000));
  assert.deepEqual(r.status(), []);
});

test('另一请求已成功也不能跳过本任务的旧进度', async () => {
  const h = harness(),
    sent = [];
  const ws = {
    sendMessage: async (_, m) => {
      const text = m.markdown.content;
      if (text === '已经完成') throw Error('ack timeout');
      sent.push(text);
    },
  };
  const first = replay(h, ws, { outcome: 'failed' });
  await first.receive(b);
  await first.poll();
  const next = replay(h, ws);
  await next.restore();
  await next.receive({ ...b, msgid: 'second' });
  await next.poll();
  assert.equal(next.unknown().length, 2);
  await next.resolve(next.unknown()[0].value, false);
  await next.poll();
  assert.equal(sent.length, 3);
  assert.match(sent[2], /^【补发进度｜[^】]+】\n已经完成$/);
  assert.match(next.unknown()[0].label, /不再补发/);
});

test('历史故障后只补发成功结论，跳过同一请求过时的工具前进度', async () => {
  const h = harness();
  const first = h.start({
    read: async () => {
      throw Error('offline');
    },
  });
  await first.receive(b);
  await first.poll();
  const sent = [];
  const next = replay(h, { sendMessage: async (_, m) => sent.push(m.markdown.content) });
  await next.restore();
  await next.poll();
  await next.poll();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^【补发结论｜[^】]+】\n仍在路上$/);
  assert.deepEqual(next.status(), []);
});
