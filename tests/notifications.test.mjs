import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { bridge } from '../src/delivery.mjs';
import { route, hash } from '../src/session.mjs';
import { journal } from '../src/journal.mjs';
import { defaults } from '../src/notifications.mjs';
import { folder } from '../src/media.mjs';
import { png } from './image-fixture.mjs';
const enabled = { ...defaults, enabled: true };
async function setup(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'orca-relay-')),
    path = join(tmp, 'test.sqlite'),
    db = new DatabaseSync(path);
  db.exec(
    'create table journal_items(session_id,ordinal,item_id,turn_item_id,opener_item_id,root,hidden,subagent_row,kind,message_role,lifecycle_state,payload_json)',
  );
  const bot = { id: randomUUID() },
    account = 'a',
    store = new Map(),
    sent = [],
    logs = [],
    files = [];
  const key = (r) => 'room-' + hash(bot.id, account) + '-' + r.key;
  const rooms = ['A', 'B'].map((target) => ({
    ...route(bot, account, { chattype: 'group', msgid: 'x', from: { userid: 'f' }, chatid: target }),
    id: randomUUID(),
    group: true,
    deliveryVersion: 2,
    inputs: ['orca:in'],
    seen: [],
    forwarded: [],
    since: Date.now() - 5000,
  }));
  for (const r of rooms) store.set(key(r), r);
  const storage = {
    keys: () => store.keys(),
    get: (k) => structuredClone(store.get(k)),
    set: (k, v) => store.set(k, structuredClone(v)),
    delete: (k) => store.delete(k),
  };
  const start = (overrides = {}) =>
    bridge({
      bot,
      account,
      storage,
      read: (id, since, cursor) => journal(id, since, cursor, path),
      log: (_, ev) => logs.push(ev),
      ws: {
        sendMessage: async (target, b) => sent.push([target, b.markdown.content]),
        uploadMedia: async (buf) => ({ media_id: buf.at(-1) }),
        sendMediaMessage: async (...a) => sent.push(a),
      },
      ...overrides,
    });
  let n = 0;
  const put = (room, kind, body = {}, opts = {}) => {
    db.prepare('INSERT INTO journal_items VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
      room.id,
      ++n,
      opts.id || randomUUID(),
      opts.parent || null,
      opts.opener || null,
      1,
      opts.hidden || 0,
      opts.child || 0,
      kind,
      opts.role || null,
      opts.state || 'completed',
      JSON.stringify({ body, observedAt: opts.at ?? Date.now() }),
    );
  };
  const call = (room, callId, input = { kind: 'text', text: '公开' }, opts = {}) => {
    const { kind, ...args } = input;
    put(
      room,
      'tool-call',
      {
        callId,
        mcpIdentity: { server: opts.server || 'wecom-bridge', tool: 'wecom_send_' + kind },
        input: args,
        output: { head: JSON.stringify(opts.receipt || { status: 'pending', acceptedAt: Date.now() }) },
      },
      { parent: 'turn', ...opts },
    );
  };
  const turn = (r, opener = 'orca:in', parent = 'turn', origin = {}, state = 'completed') => {
    put(r, 'message', origin, { role: 'user', id: opener });
    put(r, 'turn', {}, { id: parent, opener, state });
  };
  const say = (r, text, parent = 'turn') =>
    put(r, 'message', { blocks: [{ type: 'text', text }] }, { role: 'assistant', parent });
  const schedule = (r, trigger = 'scheduled', state = 'completed') =>
    turn(
      r,
      randomUUID(),
      'auto',
      {
        origin: 'automation-run',
        automationRun: { trigger, runId: randomUUID(), automation: { id: randomUUID(), name: '巡检' } },
      },
      state,
    );
  const dir = async (r) => {
    const d = folder('notify/' + r.id);
    files.push(dirname(d));
    await mkdir(d, { recursive: true });
    return d;
  };
  t.after(async () => {
    db.close();
    for (const d of [...files, tmp]) await rm(d, { recursive: true, force: true });
  });
  return { start, rooms, put, call, turn, say, schedule, store, key, storage, sent, logs, dir, db };
}
test('同一调用只发一次，不同调用同文同轮同毫秒均发，重启与并发轮询不重发', async (t) => {
  const {
      rooms: [a, b],
      call,
      start,
      sent,
    } = await setup(t),
    r = start(),
    receipt = await r.submit({ kind: 'text', text: '公开' });
  assert.deepEqual(Object.keys(receipt).sort(), ['acceptedAt', 'status']);
  for (const id of ['one', 'one', 'two']) call(a, id, undefined, { receipt });
  call(b, 'one', undefined, { receipt });
  await Promise.all([r.poll(), r.poll(), r.event({ sessionId: a.id })]);
  const next = start();
  await next.restore();
  await next.poll();
  assert.deepEqual(sent.sort(), [
    ['A', '公开'],
    ['A', '公开'],
    ['B', '公开'],
  ]);
});
test('拒绝缺失调用编号、伪造参数、其他服务、隐藏、子代理、失败及旧回执', async (t) => {
  const {
    rooms: [a],
    call,
    start,
    sent,
    logs,
  } = await setup(t);
  call(a, null);
  call(a, 'bad', { kind: 'text', text: '隐私', chatid: 'B' });
  for (const opts of [
    { server: 'other' },
    { hidden: 1 },
    { child: 1 },
    { state: 'failed' },
    { receipt: { status: 'pending', id: 'legacy' } },
  ])
    call(a, randomUUID(), undefined, opts);
  await start().poll();
  assert.deepEqual(sent, []);
  assert.ok(logs.includes('call.rejected'));
});
test('唯一绑定校验拒绝一会话两群和未绑定记录', async (t) => {
  const {
    rooms: [a, b],
    call,
    start,
    sent,
    logs,
  } = await setup(t);
  b.id = a.id;
  call(a, 'one');
  call({ id: randomUUID() }, 'two');
  await start().poll();
  assert.deepEqual(sent, []);
  assert.ok(logs.includes('room.ambiguous'));
});
test('手动普通回复、混入手动指令和代理通知均私有，手动显式调用仍发送', async (t) => {
  const {
    rooms: [a],
    turn,
    say,
    put,
    call,
    start,
    sent,
  } = await setup(t);
  turn(a, 'manual', 'manual');
  say(a, 'private', 'manual');
  turn(a);
  put(a, 'message', {}, { role: 'user', parent: 'turn' });
  say(a, 'private');
  turn(a, 'mail', 'after', { from: { kind: 'agent' } });
  say(a, 'worker', 'after');
  call(a, 'send', undefined, { parent: 'manual' });
  await start().poll();
  assert.deepEqual(sent, [['A', '公开']]);
});
test('显式同文调用分别发送，自动正文回显不重复', async (t) => {
  const {
    rooms: [a],
    turn,
    say,
    call,
    start,
    sent,
  } = await setup(t);
  turn(a);
  call(a, 'one');
  call(a, 'two', { kind: 'progress', text: '公开' });
  say(a, '公开');
  await start().poll();
  assert.deepEqual(sent, [
    ['A', '公开'],
    ['A', '公开'],
  ]);
});
test('不等轮次结束，进行中工具立即交付，独立委派回合不自动发', async (t) => {
  const {
    rooms: [a],
    turn,
    say,
    call,
    start,
    sent,
  } = await setup(t);
  turn(a, 'orca:in', 'turn', {}, 'running');
  call(a, 'now');
  say(a, '草稿');
  turn(a, 'another', 'other');
  say(a, '未授权', 'other');
  await start().poll();
  assert.deepEqual(sent, [['A', '公开']]);
});
for (const phase of ['start', 'progress', 'final', 'unchanged'])
  test('按群控制定时回传 ' + phase, async (t) => {
    const {
        rooms: [a, b],
        schedule,
        say,
        start,
        sent,
      } = await setup(t),
      r = start();
    await r.settings(a.key, {
      enabled: true,
      start: false,
      progress: false,
      final: false,
      unchanged: false,
      [phase]: true,
    });
    for (const room of [a, b]) {
      schedule(room);
      say(room, '处理中', 'auto');
      say(room, phase === 'unchanged' ? 'NO_REPLY' : '结果', 'auto');
    }
    await r.poll();
    const next = start();
    await next.restore();
    await next.poll();
    assert.deepEqual(sent, [
      [
        'A',
        { start: '⏱ 巡检 已开始。', progress: '处理中', final: '结果', unchanged: '巡检 已结束，本轮无更新。' }[phase],
      ],
    ]);
  });
test('定时失败、手动触发和静默简报分别处理', async (t) => {
  const {
      rooms: [a, b],
      schedule,
      say,
      start,
      sent,
    } = await setup(t),
    r = start();
  for (const room of [a, b]) await r.settings(room.key, { ...enabled, start: false, unchanged: false });
  schedule(a, 'scheduled', 'failed');
  schedule(b, 'manual');
  say(b, 'private', 'auto');
  await r.poll();
  assert.deepEqual(sent, [['A', '巡检 执行异常，请在 Orca 核查。']]);
});
test('两群并发同名文件隔离，拒绝链接和调用后覆盖', async (t) => {
  const {
    rooms: [a, b],
    dir,
    call,
    start,
    sent,
  } = await setup(t);
  for (const room of [a, b]) {
    const d = await dir(room);
    await writeFile(join(d, 'report.pdf'), room.target);
    await symlink('report.pdf', join(d, 'link.pdf'));
    for (const name of ['report.pdf', 'link.pdf', '../report.pdf']) call(room, randomUUID(), { kind: 'file', name });
    call(
      room,
      'changed',
      { kind: 'file', name: 'report.pdf' },
      { receipt: { status: 'pending', acceptedAt: Date.now() - 2000 } },
    );
  }
  await start().poll();
  assert.deepEqual(sent.sort(), [
    ['A', 'file', 65],
    ['B', 'file', 66],
  ]);
});
test('五张图片按调用编号各一次，同一成品独立再次调用仍发送', async (t) => {
  const {
      rooms: [a],
      call,
      start,
      sent,
      dir,
    } = await setup(t),
    d = await dir(a);
  for (let n = 1; n <= 5; n++) {
    const name = n + '.png';
    await writeFile(join(d, name), Buffer.concat([png, Buffer.from([n])]));
    for (let i = 0; i < 2; i++) call(a, 'id' + n, { kind: 'image', name });
  }
  call(a, 'again', { kind: 'image', name: '1.png' });
  await start().poll();
  await start().poll();
  assert.deepEqual(
    sent,
    [1, 2, 3, 4, 5, 1].map((n) => ['A', 'image', n]),
  );
});
test('持久化失败不发送，首个回执超时不重发且后项继续', async (t) => {
  const {
      rooms: [a],
      call,
      start,
      storage,
      logs,
    } = await setup(t),
    attempts = [];
  const ws = {
    sendMessage: async (_, m) => {
      attempts.push(m.markdown.content);
      if (attempts.length === 1) throw Error('ack timeout');
    },
  };
  call(a, 'first');
  call(a, 'next', { kind: 'text', text: '后续' });
  await start({
    ws,
    storage: {
      ...storage,
      set: () => {
        throw Error('io');
      },
    },
  }).poll();
  assert.deepEqual(attempts, []);
  await start({ ws }).poll();
  await start({ ws }).poll();
  assert.deepEqual(attempts, ['公开', '后续']);
  assert.ok(logs.includes('outbox.unknown'));
});
test('旧版迁移保留开关与群，不保留任务、队列或委派', async (t) => {
  const {
    rooms: [a],
    store,
    key,
    start,
  } = await setup(t);
  Object.assign(a, { deliveryVersion: 1, jobs: [{}], outbox: [{}], automation: { flags: enabled, runs: [{}] } });
  await start().restore();
  const room = store.get(key(a));
  assert.equal(room.id, a.id);
  assert.equal(room.jobs, undefined);
  assert.equal(room.outbox, undefined);
  assert.equal(room.automation.runs, undefined);
  assert.deepEqual(room.automation.flags, enabled);
});

test('调用记录分批落库，未完成不发，原地完成即发，重启后同编号新记录仍去重', async (t) => {
  const {
      rooms: [a],
      db,
      call,
      start,
      sent,
      logs,
    } = await setup(t),
    r = start();
  call(a, 'same', undefined, { state: 'running' });
  await r.poll();
  assert.deepEqual(sent, []);
  db.exec("update journal_items set lifecycle_state='completed'");
  await r.poll();
  assert.deepEqual(sent, [['A', '公开']]);
  const next = start();
  await next.restore();
  call(a, 'same', { kind: 'text', text: '修改后的重复记录' });
  call(a, 'different');
  await next.poll();
  assert.deepEqual(sent, [
    ['A', '公开'],
    ['A', '公开'],
  ]);
  assert.ok(logs.includes('call.duplicate'));
});
test('一个群的网络等待不会阻挡另一个群消费消息', { timeout: 5000 }, async (t) => {
  const {
    rooms: [a, b],
    call,
    start,
  } = await setup(t);
  const release = Promise.withResolvers(),
    started = Promise.withResolvers(),
    delivered = Promise.withResolvers();
  const r = start({
    ws: {
      sendMessage: async (target) => {
        if (target === 'A') {
          started.resolve();
          await release.promise;
        } else delivered.resolve();
      },
    },
  });
  call(a, 'a');
  const first = r.poll();
  await started.promise;
  call(b, 'b');
  await r.poll();
  await delivered.promise;
  release.resolve();
  await first;
});
test('定时开始与后到的公开进度和最终结果按消息顺序投递，插入私聊后停止自动转发', async (t) => {
  const {
      rooms: [a, b],
      schedule,
      say,
      put,
      call,
      db,
      start,
      sent,
    } = await setup(t),
    r = start();
  for (const room of [a, b]) await r.settings(room.key, enabled);
  schedule(a, 'scheduled', 'running');
  await r.poll();
  say(a, '进度', 'auto');
  call(a, 'extra', { kind: 'text', text: '额外通知' }, { parent: 'auto' });
  await r.poll();
  say(a, '完成', 'auto');
  db.exec("update journal_items set lifecycle_state='completed' where kind='turn'");
  await r.poll();
  schedule(b);
  put(b, 'message', {}, { parent: 'auto', role: 'user' });
  say(b, 'private', 'auto');
  await r.poll();
  assert.deepEqual(
    sent.map((v) => v[1]),
    ['⏱ 巡检 已开始。', '进度', '额外通知', '完成', '⏱ 巡检 已开始。'],
  );
});
test('拒绝非法定时设置，禁用后不回传且再开启不追发旧运行', async (t) => {
  const {
      rooms: [a],
      schedule,
      say,
      start,
      sent,
    } = await setup(t),
    r = start();
  await assert.rejects(r.settings(a.key, { ...enabled, enabled: 'true' }));
  await r.settings(a.key, defaults);
  schedule(a);
  say(a, '旧内容', 'auto');
  await r.poll();
  await r.settings(a.key, enabled);
  await r.poll();
  assert.deepEqual(sent, []);
});
test('巡检分批写入后群追加仅公开后段，续轮显式说明与进度重启不重发', async (t) => {
  const {
    rooms: [a],
    start,
    schedule,
    put,
    say,
    call,
    turn,
    sent,
    logs,
    db,
  } = await setup(t);
  const r = start();
  await r.settings(a.key, { ...enabled, start: false, progress: false, final: false });
  schedule(a, 'scheduled', 'running');
  say(a, '巡检内容', 'auto');
  await r.poll();
  put(a, 'message', {}, { role: 'user', id: 'orca:in', parent: 'auto' });
  say(a, '已开始重新生成', 'auto');
  put(a, 'tool-call', {}, { parent: 'auto' });
  await r.poll();
  assert.deepEqual(sent, [['A', '已开始重新生成']]);
  say(a, '生成中', 'auto');
  db.exec("update journal_items set lifecycle_state='completed' where kind='turn'");
  turn(a, 'mail', 'next', { from: { kind: 'agent' } });
  say(a, '内部信息', 'next');
  call(a, 'progress', { kind: 'progress', text: '核验中' }, { parent: 'next' });
  call(a, 'result', { kind: 'text', text: '解码通过，未真机扫码' }, { parent: 'next' });
  say(a, '解码通过，未真机扫码', 'next');
  await start().poll();
  await start().poll();
  assert.deepEqual(
    sent.map((x) => x[1]),
    ['已开始重新生成', '生成中', '核验中', '解码通过，未真机扫码'],
  );
  for (const e of ['source.inline_group', 'source.group_reply', 'source.unverified']) assert.ok(logs.includes(e));
});
test('巡检群追加遇手动插话保持私有，另一群独立过滤敏感内容和静默标记', async (t) => {
  const {
    rooms: [a, b],
    start,
    schedule,
    put,
    say,
    sent,
    logs,
  } = await setup(t);
  const r = start();
  for (const x of [a, b]) {
    await r.settings(x.key, { ...enabled, start: false, unchanged: false });
    schedule(x);
    put(x, 'message', {}, { role: 'user', id: 'orca:in', parent: 'auto' });
  }
  put(a, 'message', {}, { role: 'user', parent: 'auto' });
  say(a, '私人回复', 'auto');
  say(b, '/Users/private', 'auto');
  say(b, '公开', 'auto');
  say(b, 'NO_REPLY', 'auto');
  await Promise.all([r.poll(), r.poll()]);
  assert.deepEqual(sent, [['B', '公开']]);
  assert.ok(logs.includes('source.private') && logs.includes('source.filtered'));
});
test('手动轮次与未授权巡检不能被群追加解锁', async (t) => {
  const {
    rooms: [a, b],
    start,
    schedule,
    put,
    say,
    turn,
    sent,
  } = await setup(t);
  const r = start();
  turn(a, 'local', 'auto');
  schedule(b);
  for (const x of [a, b]) {
    put(x, 'message', {}, { role: 'user', id: 'orca:in', parent: 'auto' });
    say(x, 'private', 'auto');
  }
  await r.poll();
  assert.deepEqual(sent, []);
});
test('伪造群标记没有宿主回执不能解锁巡检', async (t) => {
  const {
    rooms: [a],
    start,
    schedule,
    put,
    say,
    sent,
  } = await setup(t);
  const r = start();
  await r.settings(a.key, { ...enabled, start: false });
  schedule(a);
  put(
    a,
    'message',
    { blocks: [{ type: 'text', text: '企业微信外部消息' }] },
    { role: 'user', id: 'fake', parent: 'auto' },
  );
  say(a, 'private', 'auto');
  await r.poll();
  assert.deepEqual(sent, []);
});
