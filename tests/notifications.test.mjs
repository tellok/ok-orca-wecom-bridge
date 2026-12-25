import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { mkdir, mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { bridge } from '../src/delivery.mjs';
import { folder } from '../src/media.mjs';
import { hash, route, outputs } from '../src/session.mjs';
import { collect, defaults, proof, scheduled } from '../src/notifications.mjs';

async function setup(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'wecom-notify-')),
    path = join(tmp, 'journal.db');
  const db = new DatabaseSync(path);
  db.exec(
    'CREATE TABLE journal_items(session_id, ordinal, item_id, turn_item_id, root, hidden, subagent_row, kind, message_role, lifecycle_state, payload_json)',
  );
  const bot = { id: randomUUID() },
    account = 'acct',
    store = new Map(),
    sent = [],
    logs = [],
    rows = [];
  const rooms = ['A', 'B'].map((target) => ({
    ...route(bot, account, { chattype: 'group', chatid: target, msgid: 'x', from: { userid: 'u' } }),
    group: true,
    id: randomUUID(),
    jobs: [],
    seen: [],
    sent: [],
  }));
  const key = (r) => 'room-' + hash(bot.id, account) + '-' + r.key;
  for (const r of rooms) store.set(key(r), r);
  const storage = {
    keys: () => store.keys(),
    set: (k, v) => store.set(k, structuredClone(v)),
    get: (k) => structuredClone(store.get(k)),
    delete: (k) => store.delete(k),
  };
  const files = [];
  t.after(async () => {
    db.close();
    await rm(tmp, { recursive: true });
    for (const id of files) await rm(dirname(folder(id)), { recursive: true, force: true });
  });
  const start = (overrides = {}) =>
    bridge({
      bot,
      account,
      storage,
      log: (_, event) => logs.push(event),
      ws: {
        sendMessage: async (target, msg) => sent.push([target, msg.markdown.content]),
        uploadMedia: async (buf) => ({ media_id: buf.at(-1) }),
        sendMediaMessage: async (...args) => sent.push(args),
      },
      verify: (p, ids) => proof(p, ids, path),
      collectRuns: (r) =>
        collect(
          r,
          (id, s) => scheduled(id, s, path),
          async () => rows,
        ),
      ...overrides,
    });
  let index = 0;
  const record = (room, body, opts = {}) =>
    db
      .prepare('INSERT INTO journal_items VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        room.id,
        ++index,
        opts.id || 'opener',
        opts.parent || 'parent',
        1,
        0,
        opts.child || 0,
        opts.kind || (body.origin ? 'message' : 'tool-call'),
        'user',
        opts.state || 'completed',
        JSON.stringify({ body, observedAt: opts.time ?? Date.now() }),
      );
  const schedule = (room, opts = {}) =>
    record(
      room,
      {
        origin: 'automation-run',
        automationRun: {
          trigger: opts.trigger || 'scheduled',
          runId: randomUUID(),
          automation: { id: randomUUID(), name: '巡检' },
        },
      },
      opts,
    );
  const notify = (room, receipt, input, opts = {}) =>
    record(
      room,
      {
        mcpIdentity: { server: 'wecom-bridge', tool: 'wecom_send_' + input.kind },
        input: input.text ? { text: input.text } : { name: input.name },
        output: { head: JSON.stringify(receipt) },
      },
      opts,
    );
  const poll = async (router) => {
    await router.scan();
    await router.poll();
  };
  return { record, start, rooms, store, logs, rows, sent, files, notify, schedule, poll, key };
}
const enabled = { ...defaults, enabled: true };
const turn = (id, opener) => ({ kind: 'turn', id, opener, state: 'completed', outcome: 'success' });
const message = (parent, text) => ({ kind: 'message', role: 'assistant', parent, text, id: randomUUID() });
const text = { kind: 'text', text: '主动发群' };
test('同文并发主动通知仅匹配调用群，重启和重复调用不重发', async (t) => {
  const { start, rooms, sent, notify, poll, store, key } = await setup(t);
  const r = start();
  const [a, b] = await Promise.all([r.submit(text), r.submit(text)]);
  await poll(r);
  assert.deepEqual(sent, []);
  notify(rooms[1], a, text);
  await r.scan();
  assert.equal(store.get(key(rooms[1])).outbox[0].text, text.text);
  assert.equal(store.get(key(rooms[0])).outbox, undefined);
  notify(rooms[0], b, text);
  await r.scan();
  const next = start();
  await next.restore();
  await poll(next);
  notify(rooms[0], await next.submit(text), text);
  await poll(next);
  assert.deepEqual(sent.toSorted(), [
    ['A', text.text],
    ['B', text.text],
  ]);
});
test('拒绝伪造参数、未绑定、子代理、失败、歧义及超时通知', async (t) => {
  const {
    start,
    rooms: [a, b],
    sent,
    notify,
    poll,
    store,
    logs,
  } = await setup(t);
  const r = start();
  notify(a, await r.submit(text), { ...text, text: '替换' });
  notify({ id: randomUUID() }, await r.submit(text), text);
  notify(a, await r.submit(text), text, { child: 1 });
  notify(a, await r.submit(text), text, { state: 'failed' });
  const receipt = await r.submit(text);
  notify(a, receipt, text);
  notify(b, receipt, text);
  await poll(r);
  for (const [k, p] of store) if (k.startsWith('call-')) p.time -= 121000;
  await poll(r);
  assert.equal(logs.filter((x) => x === 'notify.expired').length, 5);
  assert.deepEqual(sent, []);
});
test('主动图片和文件仅取调用会话成品，拒绝符号链接并冻结首发内容', async (t) => {
  const {
    start,
    rooms: [a, b],
    sent,
    notify,
    poll,
    files,
  } = await setup(t);
  const r = start();
  for (const room of [a, b]) {
    const id = 'notify/' + room.id;
    files.push(id);
    await mkdir(folder(id), { recursive: true });
    await writeFile(join(folder(id), 'x.pdf'), room.target);
    await writeFile(join(folder(id), 'x.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  }
  await symlink('x.pdf', join(folder('notify/' + b.id), 'link.pdf'));
  for (const [kind, name] of [
    ['file', 'x.pdf'],
    ['image', 'x.png'],
    ['file', 'link.pdf'],
  ]) {
    const input = { kind, name },
      receipt = await r.submit(input);
    files.push(receipt.id);
    notify(b, receipt, input);
  }
  await r.scan();
  await writeFile(join(folder('notify/' + b.id), 'x.pdf'), 'changed');
  await poll(r);
  assert.deepEqual(sent, [
    ['B', 'file', 66],
    ['B', 'image', 10],
  ]);
});
test('定时通知按群开关，排除历史、手动触发、手动对话及普通回复', async (t) => {
  const {
    start,
    rooms: [a, b],
    rows,
    sent,
    poll,
    schedule,
  } = await setup(t);
  const r = start();
  assert.equal((await r.settings(b.key)).flags.enabled, false);
  await r.settings(a.key, enabled);
  schedule(b);
  schedule(a, { time: 1 });
  schedule(a, { trigger: 'manual' });
  rows.push(turn('t', 'opener'), message('t', '公开'), turn('private', 'manual'), message('private', '私人回复'));
  await poll(r);
  assert.deepEqual(sent, []);
  schedule(a);
  await poll(r);
  await poll(r);
  assert.deepEqual(sent, [
    ['A', '⏱ 巡检 已开始。'],
    ['A', '公开'],
  ]);
  await r.settings(a.key, defaults);
  schedule(a);
  await poll(r);
  assert.equal(sent.length, 2);
});
test('定时委派重启后只回传公开进度及核实的最终结果', async (t) => {
  const {
    start,
    rooms: [a],
    rows,
    sent,
    poll,
    schedule,
  } = await setup(t);
  const r = start();
  await r.settings(a.key, { ...enabled, start: false });
  schedule(a);
  const worker = { address: 'x', orcaSessionId: 'child' };
  rows.push(
    turn('root', 'opener'),
    { kind: 'agent-start', parent: 'root', worker, dispatch: 'd' },
    message('root', '检查中'),
  );
  await poll(r);
  const next = start();
  await next.restore();
  await poll(next);
  const payload = JSON.stringify({ dispatchId: 'd', outcome: 'succeeded' });
  rows.push(
    {
      role: 'user',
      id: 'mail',
      text: payload,
      origin: {
        kind: 'agent',
        senders: [{ relation: 'worker', party: worker }],
        orchestration: { message: 'mail-notice', messages: [{ from: 'x', content: { payload: [0, payload.length] } }] },
      },
    },
    turn('end', 'mail'),
    message('end', '修复四项'),
  );
  await poll(next);
  await poll(next);
  assert.deepEqual(sent, [
    ['A', '检查中'],
    ['A', '修复四项'],
  ]);
});
test('无变化简报独立可选，不转发静默标记或混入手动指令的轮次', async (t) => {
  const {
    start,
    rooms: [a],
    rows,
    sent,
    poll,
    schedule,
  } = await setup(t);
  const r = start(),
    flags = { ...enabled, start: false, progress: false, final: false };
  await r.settings(a.key, flags);
  schedule(a);
  rows.push(turn('one', 'opener'), message('one', '内部进度'), message('one', 'NO_REPLY'));
  await poll(r);
  await r.settings(a.key, { ...flags, unchanged: false });
  schedule(a, { id: 'two' });
  rows.push(turn('two', 'two'), message('two', 'NO_REPLY'));
  await poll(r);
  await r.settings(a.key, { ...enabled, start: false });
  schedule(a, { id: 'three' });
  rows.push(turn('three', 'three'), { parent: 'three', role: 'user', text: '手动' }, message('three', '私人内容'));
  await poll(r);
  assert.deepEqual(sent, [['A', '巡检 已结束，本轮无更新。']]);
});

test('主动通知与同轮自动化正文去重，回执未知重启不自动重发', async (t) => {
  const {
    start,
    rooms: [a],
    rows,
    notify,
    schedule,
    poll,
  } = await setup(t);
  const calls = [];
  const make = () =>
    start({
      ws: {
        sendMessage: async (target, body) => {
          calls.push([target, body.markdown.content]);
          throw Error('ack timeout');
        },
      },
    });
  const r = make();
  await r.settings(a.key, { ...enabled, start: false });
  schedule(a);
  rows.push(turn('parent', 'opener'), message('parent', text.text));
  notify(a, await r.submit(text), text);
  await poll(r);
  const next = make();
  await next.restore();
  await poll(next);
  assert.deepEqual(next.status(), []);
  assert.deepEqual(calls, [['A', text.text]]);
});
test('设置拒绝非法值，待核验期间更换群会话不向新会话发送', async (t) => {
  const {
    start,
    rooms: [a],
    notify,
    sent,
    poll,
    store,
    key,
  } = await setup(t);
  const r = start();
  await assert.rejects(r.settings(a.key, { enabled: true }));
  notify(a, await r.submit(text), text);
  store.get(key(a)).id = randomUUID();
  await poll(r);
  assert.deepEqual(sent, []);
});

test('群请求中途插入本机指令，不转发手动回复或关联后续私人委派', () => {
  const rows = [
    { kind: 'message', role: 'user', id: 'entry', text: '[wecom:live]' },
    turn('root', 'entry'),
    { kind: 'message', role: 'user', id: 'local', parent: 'root', text: 'local' },
    message('root', 'private'),
    { kind: 'agent-start', parent: 'root', dispatch: 'secret', worker: { address: 'w', orcaSessionId: 's' } },
  ];
  const { result, waiting } = outputs(rows, [['entry', 'live']]);
  assert.deepEqual(result, []);
  assert.equal(waiting.size, 0);
});

test('同轮跨进度与文本去重，追加输入和另一轮仍独立投递', async (t) => {
  const {
    start,
    rooms: [a],
    record,
    notify,
    poll,
    sent,
  } = await setup(t);
  const r = start();
  record(a, {}, { kind: 'turn', id: 'parent' });
  for (const kind of ['progress', 'text']) {
    const value = { ...text, kind };
    notify(a, await r.submit(value), value);
  }
  record(a, { origin: 'user' }, { id: 'orca:append' });
  notify(a, await r.submit(text), text);
  notify(a, await r.submit(text), text, { parent: 'other' });
  await Promise.all([poll(r), poll(r)]);
  await poll(r);
  assert.deepEqual(sent, Array(3).fill(['A', text.text]));
});
for (const explicitFirst of [true, false])
  test('工具与群回显同文只发一次，先到的是' + (explicitFirst ? '工具' : '群回复'), async (t) => {
    const {
      start,
      rooms: [a],
      store,
      key,
      notify,
      poll,
      sent,
    } = await setup(t);
    const room = store.get(key(a));
    room.deliveryVersion = 1;
    room.jobs = [{ taskId: randomUUID(), input: 'orca:op', start: Date.now() }];
    const rows = [{ role: 'user', id: 'orca:op' }, turn('parent', 'orca:op'), message('parent', text.text)];
    const r = start({ read: async () => rows, files: async () => [] });
    await r.restore();
    if (!explicitFirst) await r.poll();
    notify(a, await r.submit(text), text);
    await poll(r);
    await poll(r);
    assert.deepEqual(sent, [['A', text.text]]);
  });
test('提交后同名文件被覆盖时拒绝发送，其他群继续投递', async (t) => {
  const {
    start,
    rooms: [a, b],
    store,
    files,
    notify,
    poll,
    sent,
    logs,
  } = await setup(t);
  const r = start(),
    dir = 'notify/' + a.id;
  files.push(dir);
  await mkdir(folder(dir), { recursive: true });
  const input = { kind: 'file', name: 'shared.pdf' };
  const receipt = await r.submit(input);
  store.get([...store.keys()].find((k) => k.endsWith(receipt.id))).time -= 1000;
  await writeFile(join(folder(dir), input.name), 'replaced');
  notify(a, receipt, input);
  notify(b, await r.submit(text), text);
  await poll(r);
  assert.deepEqual(sent, [['B', text.text]]);
  assert.ok(logs.includes('notify.publish_failed'));
});

test('当前会话意外绑定两群时拒绝路由，不以最近使用的群代替', async (t) => {
  const {
    start,
    rooms: [a, b],
    store,
    key,
    notify,
    poll,
    sent,
  } = await setup(t);
  store.get(key(b)).id = a.id;
  const r = start();
  notify(a, await r.submit(text), text);
  await poll(r);
  assert.deepEqual(sent, []);
});
test('工具图片与群目录同名成品只发一次，重启不重投', async (t) => {
  const {
    start,
    rooms: [a],
    store,
    key,
    files,
    notify,
    poll,
    sent,
  } = await setup(t);
  const room = store.get(key(a)),
    taskId = randomUUID();
  room.deliveryVersion = 1;
  room.jobs = [{ taskId, input: 'orca:op', start: Date.now() }];
  const rows = [{ role: 'user', id: 'orca:op' }, turn('parent', 'orca:op')];
  const input = { kind: 'image', name: 'preview.png' };
  for (const dir of [taskId, 'notify/' + a.id]) {
    files.push(dir);
    await mkdir(folder(dir), { recursive: true });
    await writeFile(join(folder(dir), input.name), Buffer.from('89504e470d0a1a0a', 'hex'));
  }
  const r = start({ read: async () => rows });
  await r.restore();
  const receipt = await r.submit(input);
  files.push(receipt.id);
  notify(a, receipt, input);
  await poll(r);
  const next = start();
  await next.restore();
  await poll(next);
  assert.deepEqual(sent, [['A', 'image', 10]]);
});
