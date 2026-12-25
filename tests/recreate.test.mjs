import { accepted } from './receipt.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { deletedChat } from '../src/journal.mjs';
import { route, hash, ensureRoom } from '../src/session.mjs';
import { bridge } from '../src/delivery.mjs';

test('删除证据必须匹配旧编号且无存活记录', async (t) => {
  const path = mkdtempSync(join(tmpdir(), 'deleted-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const db = join(path, 'test.db'),
    id = randomUUID();
  const run = (sql) => execFileSync('/usr/bin/sqlite3', [db, sql]);
  await assert.rejects(deletedChat(id, db));
  await assert.rejects(deletedChat("bad'", db));
  run(
    'create table agent_session_store_meta(key text primary key,value text);create table agent_session_records(session_id text)',
  );
  const check = () => deletedChat(id, db);
  assert.equal(await check(), false);
  const mark = (chatId, sessionIds) =>
    run(
      `replace into agent_session_store_meta values('chat.deleted:${id}','${JSON.stringify({ chatId, sessionIds })}')`,
    );
  mark(id, [randomUUID()]);
  assert.equal(await check(), false);
  mark(randomUUID(), [id]);
  assert.equal(await check(), false);
  mark(id, [id]);
  assert.equal(await check(), true);
  run(`insert into agent_session_records values('${id}')`);
  assert.equal(await check(), false);
});

function fixture(single = false) {
  const bot = { id: 'bot' },
    account = 'a',
    id = randomUUID(),
    fresh = randomUUID();
  const body = { msgid: 'one', chatid: 'chat-abcdef', chattype: single ? 'single' : 'group', from: { userid: 'u' } };
  const old = {
    ...route(bot, account, { ...body, chatname: '设计' }),
    group: !single,
    id,
    alias: '设计',
    deliveryVersion: 1,
    jobs: [{ taskId: 'old', input: 'orca:old', start: 1 }],
    outbox: [],
    seen: [hash('seen')],
    sent: ['old'],
    after: 44,
  };
  const key = 'room-' + hash(bot.id, account) + '-' + old.key;
  const data = new Map([[key, old]]),
    events = [],
    sent = [],
    names = [],
    launches = [];
  const storage = {
    get: (k) => structuredClone(data.get(k)),
    set: (k, v) => data.set(k, structuredClone(v)),
    keys: () => data.keys(),
  };
  const options = {
    bot,
    account,
    storage,
    ws: { sendMessage: async () => {} },
    prepare: async (_, b) => b.msgid,
    log: (_, event) => events.push(event),
    ensure: (b, r) =>
      ensureRoom(b, r, async (cmd, op, ...args) => {
        if (op === 'chats') return { chats: [{ id: fresh }] };
        names.push(args.at(-1));
      }),
    isDeleted: async (value) => value === id,
    launch: async () => {
      launches.push(1);
      return fresh;
    },
    send: async (...args) => {
      sent.push(args);
      return accepted(args[0], args[1]);
    },
  };
  return {
    body,
    old,
    fresh,
    events,
    sent,
    names,
    launches,
    room: () => data.get(key),
    data,
    start: (overrides) => bridge({ ...options, ...overrides }),
  };
}

test('轮询中并发提及只重建一次，保留别名、隔离旧任务且重启去重', async () => {
  const f = fixture(),
    gate = Promise.withResolvers();
  const r = f.start({ read: () => gate.promise });
  await r.restore();
  await r.receive({ ...f.body, msgid: 'seen' });
  assert.equal(f.launches.length, 0);
  const poll = r.poll();
  const received = Promise.all([r.receive({ ...f.body, chatname: '其他' }), r.receive({ ...f.body, msgid: 'two' })]);
  gate.resolve([]);
  await Promise.all([poll, received]);
  const restart = f.start();
  await restart.restore();
  await restart.receive(f.body);
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.names, [f.old.title]);
  assert.equal(f.room().alias, '设计');
  assert.deepEqual(f.sent, [
    [f.fresh, 'one'],
    [f.fresh, 'two'],
  ]);
  assert.equal(f.room().jobs.length, 2);
  assert.equal(f.room().after, undefined);
  assert.deepEqual(f.room().sent, []);
  assert.equal(f.room().outbox, undefined);
  assert.equal([...f.data.entries()].find(([k]) => k.startsWith('retired-'))[1].jobs[0].taskId, 'old');
  assert.equal(await restart.submit({ token: 'old', kind: 'text', text: 'late' }), null);
  assert.ok(f.events.includes('session.deleted_confirmed') && f.events.includes('session.recreated'));
});

for (const reason of [
  '关闭',
  'Home',
  '列表超时',
  '列表损坏',
  '空列表',
  '无删除记录',
  '数据库异常',
  '历史缺失',
  '私聊',
]) {
  test(reason + '不触发重建', async () => {
    const f = fixture(reason === '私聊');
    let checks = 0;
    const r = f.start({
      ensure: (bot, room) =>
        ensureRoom(bot, room, async () => {
          if (reason === '列表超时') throw Error('timeout');
          if (reason === '列表损坏') return {};
          if (reason === '历史缺失') throw Error("Codex couldn't find this chat's saved conversation");
          return {
            chats: ['关闭', 'Home'].includes(reason)
              ? [{ id: f.old.id, closed: reason === '关闭', home: reason === 'Home' }]
              : reason === '空列表'
                ? []
                : [{ id: 'home', home: true }],
          };
        }),
      isDeleted: async () => {
        checks++;
        if (reason === '数据库异常') throw Error('busy');
        return false;
      },
    });
    await assert.rejects(r.receive(f.body));
    assert.equal(checks, ['无删除记录', '数据库异常'].includes(reason) ? 1 : 0);
    assert.equal(f.launches.length, 0);
    assert.deepEqual(f.room(), f.old);
    assert.deepEqual(f.sent, []);
    if (reason === '数据库异常') assert.ok(f.events.includes('session.deletion_check_failed'));
    if (reason === '无删除记录') assert.ok(f.events.includes('session.missing_unconfirmed'));
  });
}

test('改名失败后重启复用已保存的新编号和原群名', async () => {
  const f = fixture();
  delete f.old.alias;
  const r = f.start({
    ensure: (b, room) =>
      ensureRoom(b, room, async (_, op) => {
        if (op === 'rename') throw Error('timeout');
        return { chats: [{ id: f.fresh }] };
      }),
  });
  await assert.rejects(r.receive(f.body));
  assert.equal(f.room().id, f.fresh);
  await f.start().receive(f.body);
  assert.deepEqual(f.names, [f.old.title]);
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.sent, [[f.fresh, 'one']]);
});
test('创建结果不明时重启也不重复创建', async () => {
  const f = fixture();
  await assert.rejects(
    f
      .start({
        launch: async () => {
          throw Error('timeout');
        },
      })
      .receive(f.body),
  );
  await assert.rejects(f.start().receive(f.body));
  assert.ok(f.events.includes('session.recreate_uncertain'));
  assert.equal(f.launches.length, 0);
  assert.deepEqual(f.sent, []);
});
