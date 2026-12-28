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
test('巡检与群追加、独立续轮、手动插入仅交付工具调用，不解析普通文字', async (t) => {
  const {
    rooms: [a],
    schedule,
    put,
    say,
    call,
    turn,
    start,
    sent,
    db,
  } = await setup(t);
  const r = start();
  await r.settings(a.key, enabled);
  schedule(a);
  say(a, '巡检过程', 'auto');
  put(a, 'message', {}, { role: 'user', parent: 'auto', id: 'orca:in' });
  say(a, 'NO_REPLY', 'auto');
  call(a, 'progress', { kind: 'progress', text: '已开始' }, { parent: 'auto' });
  say(a, '无变化', 'auto');
  turn(a, 'worker', 'later', { from: { kind: 'agent' } });
  call(a, 'final', { kind: 'text', text: '完成' }, { parent: 'later' });
  say(a, '完成', 'later');
  put(a, 'message', {}, { role: 'user', parent: 'later' });
  say(a, '私有', 'later');
  db.exec("update journal_items set lifecycle_state='failed' where item_id='auto'");
  await r.poll();
  await start().poll();
  assert.deepEqual(sent, [
    ['A', '已开始'],
    ['A', '完成'],
  ]);
});
test('显式调用按参数交付，不解释特殊文字', async (t) => {
  const {
    rooms: [a],
    call,
    sent,
    start,
  } = await setup(t);
  for (const text of ['NO_REPLY', '无变化', 'Viewed image']) call(a, text, { kind: 'text', text });
  await start().poll();
  assert.deepEqual(
    sent.map((x) => x[1]),
    ['NO_REPLY', '无变化', 'Viewed image'],
  );
});
test('群路由同步排除歧义、重建和私聊，拒绝非法通知偏好', async (t) => {
  const {
    rooms: [a, b],
    start,
  } = await setup(t);
  const r = start();
  await assert.rejects(r.settings(a.key, { ...enabled, start: 'yes' }));
  assert.equal((await r.bindings()).length, 2);
  b.id = a.id;
  assert.deepEqual(await r.bindings(), []);
  b.id = randomUUID();
  b.group = false;
  a.rebuilding = true;
  assert.deepEqual(await r.bindings(), []);
});
