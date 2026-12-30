import test from 'node:test';
import assert from 'node:assert/strict';
import { directory } from '../src/names.mjs';
import { bridge } from '../src/delivery.mjs';
import { hash, ensureRoom } from '../src/session.mjs';
import { accepted } from './receipt.mjs';
const bot = { id: 'bot' },
  account = 'account',
  target = 'abcdefgh12345678';
const rows = [
  { chat_id: target, chat_type: 'single', chat_name: '小王(wang)' },
  { chat_id: target, chat_type: 'group', chat_name: '工作群' },
];
function rig() {
  const data = new Map(),
    titles = new Map(),
    logs = [],
    writes = [];
  const prefix = 'room-' + hash(bot.id, account) + '-';
  const storage = { keys: () => data.keys(), get: (k) => structuredClone(data.get(k)), set: (k, v) => data.set(k, v) };
  function add(group, extra = {}) {
    const key = hash(bot.id, account, group ? 'group' : 'single', target);
    const title = group ? '企业微信-群聊-345678' : '企业微信-私聊-abcdefgh';
    const id = group ? 'g' : 's';
    const room = {
      id,
      key,
      group,
      target,
      title,
      named: title,
      seen: ['old'],
      inputs: ['old'],
      deliveryVersion: 2,
      ...extra,
    };
    data.set(prefix + key, room);
    titles.set(id, room.title);
    return () => storage.get(prefix + key);
  }
  async function call(...args) {
    if (args[0] === 'bot') return { chats: [...titles].map(([id, title]) => ({ id, title })) };
    assert.deepEqual(args.slice(0, 3), ['chat', 'rename', '--session']);
    writes.push(args[3]);
    titles.set(args[3], args[5]);
  }
  function start(lookup = async () => rows) {
    return bridge({
      bot,
      account,
      lookup,
      storage,
      log: (...args) => logs.push(args),
      ensure: (b, r, _, prev) => ensureRoom(b, r, call, prev),
      prepare: async () => 'msg',
      send: async (id) => accepted(id, 'new'),
    });
  }
  return { add, start, titles, logs, writes };
}
test('企微只读查询解析网关响应，复用授权，失效后重新授权', async () => {
  let auth = 0,
    failed = false;
  const lookup = directory('bot', 'private', async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/get_cli_config')) {
      assert.ok(!init.body.includes('private'));
      assert.equal(JSON.parse(init.body).bot_id, 'bot');
      return Response.json({ token: 'test' + ++auth });
    }
    assert.equal(url, 'https://qyapi.weixin.qq.com/cli/message/aibot/sessions/list');
    assert.equal(init.headers.Authorization, 'Bearer test' + auth);
    return Response.json(
      failed ? { errcode: 853004 } : { results_json: JSON.stringify({ result: JSON.stringify({ sessions: rows }) }) },
    );
  });
  assert.deepEqual(await lookup(), rows);
  failed = true;
  await assert.rejects(lookup(), { code: 853004 });
  failed = false;
  assert.deepEqual(await lookup(), rows);
  assert.equal(auth, 2);
});
test('启动原地同步同编号不同类型，缓存跨重启，缺失和失败不改名', async () => {
  const f = rig(),
    s = f.add(false),
    g = f.add(true, { automation: { flags: { enabled: true } } });
  const a = f.start();
  await a.restore();
  await a.syncNames();
  assert.equal(s().title, '企业微信-私聊-小王(wang)');
  assert.equal(g().title, '企业微信-群聊-工作群');
  assert.equal((await a.groups())[0].label, g().title);
  assert.equal(g().automation.flags.enabled, true);
  assert.deepEqual(s().seen, ['old']);
  assert.deepEqual(s().inputs, ['old']);
  await f.start(async () => []).syncNames();
  await f
    .start(async () => {
      throw Error('private');
    })
    .syncNames();
  assert.equal(s().wecomName, '小王(wang)');
  assert.equal(f.writes.length, 2);
  assert.ok(f.logs.some((x) => x[1] === 'names.lookup_failed'));
  assert.doesNotMatch(JSON.stringify(f.logs), /小王|工作群|private|abcdefgh/);
});
test('插件备注与 Orca 手工标题优先，企微改名只更新缓存', async () => {
  const f = rig(),
    s = f.add(false),
    g = f.add(true, { alias: '备注', title: '备注', named: '备注' });
  f.titles.set('s', '自己改的');
  await f.start().syncNames();
  await f.start(async () => rows.map((r) => ({ ...r, chat_name: '新名字' }))).syncNames();
  assert.equal(s().title, '自己改的');
  assert.equal(g().title, '备注');
  assert.equal(g().wecomName, '新名字');
  assert.deepEqual(f.writes, []);
});
test('缺失会话不重建，名称缓存仍可用，单条异常不阻断其他会话', async () => {
  const f = rig(),
    s = f.add(false),
    g = f.add(true);
  f.titles.delete('g');
  await f.start().syncNames();
  assert.equal(g().id, 'g');
  assert.equal(g().wecomName, '工作群');
  assert.equal(s().wecomName, '小王(wang)');
  assert.deepEqual(f.writes, ['s']);
});
test('慢查询合并并发且不阻塞入站，保留更新中的输入记录', async () => {
  const f = rig(),
    s = f.add(false);
  let resolve,
    calls = 0;
  const a = f.start(() => {
    calls++;
    return new Promise((r) => {
      resolve = r;
    });
  });
  const p = a.syncNames();
  const q = a.syncNames();
  await a.receive({ msgid: 'in', chattype: 'single', from: { userid: target } });
  resolve(rows);
  await Promise.all([p, q]);
  assert.equal(calls, 1);
  assert.deepEqual(s().inputs, ['old', 'orca:new']);
  assert.equal(s().wecomName, '小王(wang)');
});
test('拒绝重复映射及其他账号，旧私聊前缀降级到末八位', async () => {
  const f = rig(),
    s = f.add(false);
  await f.start(async () => [...rows, rows[0], { ...rows[0], chat_id: 'different' }]).syncNames();
  assert.equal(s().title, '企业微信-私聊-12345678');
  assert.equal(s().wecomName, undefined);
});
test('企微改名后保持同一会话', async () => {
  const f = rig();
  const s = f.add(false);
  const a = f.start();
  await a.syncNames();
  const old = s();
  await f.start(async () => [{ ...rows[0], chat_name: '新名称' }]).syncNames();
  assert.equal(s().title, '企业微信-私聊-新名称');
  assert.equal(s().id, old.id);
  assert.deepEqual(s().inputs, old.inputs);
});
test('新会话不等待目录，近期已查询仍能拉取新增用户', async () => {
  const data = new Map();
  let calls = 0;
  const done = Promise.withResolvers();
  const router = bridge({
    bot,
    account,
    storage: {
      get: (k) => structuredClone(data.get(k)),
      keys: () => data.keys(),
      set: (k, r) => {
        data.set(k, r);
        if (r.wecomName) done.resolve(r);
      },
    },
    lookup: async () => (++calls === 1 ? [] : rows),
    prepare: async () => 'msg',
    ensure: async (_, r) => {
      r.id ??= 'new';
      r.named = r.title;
    },
    send: async (id) => accepted(id, 'first'),
  });
  await router.syncNames();
  await router.receive({ msgid: 'first', chattype: 'single', from: { userid: target } });
  const r = await done.promise;
  assert.equal(r.title, '企业微信-私聊-小王(wang)');
  assert.deepEqual(r.inputs, ['orca:first']);
  assert.equal(calls, 2);
});
