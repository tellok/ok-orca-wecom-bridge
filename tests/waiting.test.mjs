import test from 'node:test';
import assert from 'node:assert/strict';
import { bridge } from '../src/delivery.mjs';
import { accepted } from './receipt.mjs';
import lines from '../src/openers.json' with { type: 'json' };
import { draw } from '../src/openers.mjs';
import { journal } from '../src/journal.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const msg = (msgid = 'm', chatid = 'A') => ({ msgid, chatid, chattype: 'group', from: { userid: 'private' } });
function rig() {
  const data = new Map(),
    sent = [],
    timers = [],
    logs = [],
    rows = [];
  let count = 0;
  const storage = {
    get: (k) => structuredClone(data.get(k)),
    set: (k, v) => data.set(k, structuredClone(v)),
    keys: () => data.keys(),
  };
  const start = (opts = {}) =>
    bridge({
      bot: { id: 'bot' },
      account: 'account',
      storage,
      ws: { sendMessage: async (t, b) => sent.push([t, b.markdown.content]) },
      log: (level, event, fields) => logs.push([event, fields]),
      read: async () => rows,
      ensure: async (_, r) => {
        r.id ??= randomUUID();
      },
      prepare: async () => 'private',
      send: async (id) => accepted(id, String(++count)),
      schedule: (run, ms) => {
        const t = { run, ms };
        timers.push(t);
        return t;
      },
      ...opts,
    });
  return { sent, logs, start, rows, timers, storage };
}
function event(source, kind = 'progress') {
  const observed = Date.now();
  return {
    source,
    observed,
    kind: 'tool-call',
    state: 'completed',
    parent: 'turn',
    ordinal: 10,
    callId: randomUUID(),
    tool: 'wecom_send_' + kind,
    args: '{"text":"计划"}',
    receipt: JSON.stringify({ acceptedAt: observed, status: 'pending' }),
  };
}
test('原二百条等待语轮内不重复，换轮首尾不同，异常状态可恢复', () => {
  assert.equal(new Set(lines).size, 200);
  let state = { left: [0, 0], last: 3 },
    last;
  for (let n = 0; n < 3; n++) {
    const round = new Set();
    for (let i = 0; i < 200; i++) {
      const d = draw(state);
      state = structuredClone(d.state);
      assert.notEqual(last, d.line);
      last = d.line;
      round.add(last);
    }
    assert.deepEqual(round, new Set(lines));
  }
});
test('群消息三秒到期只发一次，重启与重复回调不补发，后来计划照发', async () => {
  const { start, sent, timers, rows, logs } = rig(),
    r = start();
  await Promise.all([r.receive(msg()), r.receive(msg())]);
  assert.equal(sent.length, 0);
  assert.ok(timers[0].ms <= 3000 && timers[0].ms > 2900);
  await Promise.all(timers.map((t) => t.run()));
  assert.equal(sent.length, 1);
  assert.ok(lines.includes(sent[0][1]));
  rows.push(event('orca:1'));
  await r.poll();
  assert.deepEqual(sent[1], ['A', '计划']);
  await start().receive(msg());
  await timers.at(-1).run();
  assert.equal(sent.length, 2);
  await start().receive(msg('n'));
  await timers.at(-1).run();
  assert.notEqual(sent[2][1], sent[0][1]);
  assert.equal(logs.filter(([e]) => e === 'wait.sent').length, 2);
});
for (const kind of ['progress', 'text']) {
  test('到期前已有对应工具，未轮询也跳过等待 ' + kind, async () => {
    const { start, sent, timers, rows, logs } = rig(),
      r = start();
    await r.receive(msg());
    rows.push(event('orca:1', kind));
    await timers[0].run();
    assert.deepEqual(sent, []);
    assert.ok(logs.some(([e]) => e === 'wait.answered'));
    await r.poll();
    assert.deepEqual(sent, [['A', '计划']]);
  });
}
test('同轮追加与跨群等待各自独立，旧调用只取消对应输入', async () => {
  const { start, sent, timers, rows } = rig(),
    r = start();
  await r.receive(msg());
  await r.receive(msg('n'));
  await r.receive(msg('m', 'B'));
  rows.push(event('orca:1'));
  await Promise.all(timers.map((t) => t.run()));
  assert.deepEqual(sent.map((x) => x[0]).sort(), ['A', 'B']);
});
test('附件准备阻塞仍按入站时间提示，网络等待不挡输入', async () => {
  const ready = Promise.withResolvers(),
    ack = Promise.withResolvers(),
    started = Promise.withResolvers();
  const { start, timers } = rig(),
    r = start({
      prepare: () => ready.promise,
      ws: {
        sendMessage: () => {
          started.resolve();
          return ack.promise;
        },
      },
    });
  const received = r.receive(msg());
  const fired = timers[0].run();
  await started.promise;
  ready.resolve('ok');
  await received;
  ack.resolve();
  await fired;
});
test('私聊和普通轮询不计时，断开与输入失败取消', async () => {
  const { start, sent, timers } = rig(),
    r = start();
  await r.receive({ ...msg(), chattype: 'single' });
  await r.poll();
  assert.equal(timers.length, 0);
  await start({ connected: () => false }).receive(msg());
  await assert.rejects(
    start({
      prepare: async () => {
        throw Error();
      },
    }).receive(msg('n')),
  );
  await Promise.all(timers.map((t) => t.run()));
  assert.deepEqual(sent, []);
});
test('存储异常不发，发送失败不重试，日志不包含错误正文', async () => {
  const { start, storage, timers, logs } = rig();
  let calls = 0;
  const r = start({
    ws: {
      sendMessage: async () => {
        calls++;
        throw Error('secret');
      },
    },
  });
  await r.receive(msg());
  await timers[0].run();
  await timers[0].run();
  await r.receive(msg('n'));
  storage.set = () => {
    throw Error('secret');
  };
  await timers[1].run();
  assert.equal(calls, 1);
  assert.ok(logs.some(([e]) => e === 'wait.check_failed'));
  assert.ok(logs.some(([e]) => e === 'wait.send_failed'));
  assert.ok(!JSON.stringify(logs).includes('secret'));
});
test('真实 SQLite 查询按开场和同轮最近输入归属，忽略普通助手文字', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'openers-')),
    path = join(dir, 'db'),
    id = randomUUID();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  db.exec(
    'create table journal_items(session_id,ordinal,item_id,turn_item_id,opener_item_id,root,hidden,subagent_row,kind,message_role,lifecycle_state,payload_json)',
  );
  const q = db.prepare('insert into journal_items values(?,?,?,?,?,1,0,0,?,?,?,?)');
  const put = (n, key, kind, parent, opener = null, role = null) =>
    q.run(
      id,
      n,
      key,
      parent,
      opener,
      kind,
      role,
      'completed',
      JSON.stringify({
        observedAt: 100,
        body: { mcpIdentity: { server: 'wecom-bridge', tool: 'wecom_send_progress' } },
      }),
    );
  put(1, 'orca:1', 'message', null, null, 'user');
  put(2, 't', 'turn', null, 'orca:1');
  put(3, 'a', 'tool-call', 't');
  put(4, 'orca:2', 'message', 't', null, 'user');
  put(5, 'm', 'message', 't', null, 'assistant');
  put(6, 'b', 'tool-call', 't');
  db.close();
  assert.deepEqual(
    (await journal(id, 0, 0, path)).map((x) => x.source),
    ['orca:1', 'orca:2'],
  );
});
