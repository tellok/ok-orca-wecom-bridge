import { accepted } from './receipt.mjs';
import { imageFixture, png } from './image-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../orca-plugin.json' with { type: 'json' };
import { hash, route, outputs, sendNow, ensureRoom } from '../src/session.mjs';
import { bridge, split } from '../src/delivery.mjs';
import { parts, prompt, folder, images, upload } from '../src/media.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const bot = { id: 'bot', workspace: 'w', agent: 'codex' };
const body = { chattype: 'group', chatid: '12345678abc', chatname: '设计', msgid: '1', from: { userid: 'a' } };
test('群名只截短展示 ID，群内共享，跨群、私聊、账号隔离', () => {
  const r = (b) => route(bot, 'a', { ...body, ...b });
  assert.equal(r().title, '企业微信-设计-678abc');
  assert.equal(r({ chatid: '12345678xyz' }).title, '企业微信-设计-678xyz');
  assert.notEqual(r().key, r({ chatid: 'different678abc' }).key);
  assert.equal(r({ chatid: 'abc' }).title, '企业微信-设计-abc');
  assert.equal(r({ chattype: 'single', from: { userid: '123456789' } }).title, '企业微信-私聊-12345678');
  assert.equal(r().key, r({ from: { userid: 'b' } }).key);
  assert.notEqual(r().key, r({ chatid: '12345678xyz' }).key);
  assert.notEqual(r().key, route(bot, 'b', body).key);
  assert.notEqual(r({ chattype: 'single' }).key, r({ chattype: 'single', from: { userid: 'b' } }).key);
  assert.throws(() => r({ chatid: '' }));
});
test('立即插入使用 --now', async () =>
  assert.deepEqual(await sendNow('x', 'hi', (...a) => a), ['agent', 'send', 'x', '--text', 'hi', '--now']));
test('拒绝 Home 和已关闭会话', async () => {
  for (const c of [{ home: true }, { closed: true }])
    await assert.rejects(ensureRoom(bot, { id: '1' }, async () => ({ chats: [{ id: '1', ...c }] })));
});
function rig() {
  const state = new Map(),
    calls = [],
    sent = [],
    rows = [];
  let launches = 0,
    failed = false;
  const start = (overrides = {}) =>
    bridge({
      bot,
      account: 'a',
      storage: { get: (k) => structuredClone(state.get(k)), set: (k, v) => state.set(k, v), keys: () => state.keys() },
      ws: {
        sendMessage: async (t, b) => {
          if (failed) throw Error();
          sent.push([t, b.markdown.content]);
        },
      },
      ensure: async (b, r) => {
        if (!r.id) r.id = 'id' + ++launches;
      },
      send: async (id, text) => {
        calls.push([id, text]);
        return accepted(id, String(calls.length - 1));
      },
      read: async () => {
        const ids = new Map();
        for (const row of rows.filter((x) => x.role === 'user')) {
          const i = calls.findIndex(([, text]) => row.text === text);
          if (i >= 0) ids.set(row.id, 'orca:' + i);
        }
        return rows.map((row) => ({
          ...row,
          id: ids.get(row.id) ?? row.id,
          opener: ids.get(row.opener) ?? row.opener,
        }));
      },
      files: async () => [],
      prepare: async (w, b, t) => t + ' ' + b.msgid,
      ...overrides,
    });
  return {
    start,
    jobs: () => [...state.values()].flatMap((r) => r.jobs || []),
    calls,
    sent,
    rows,
    fail: (v) => {
      failed = v;
    },
  };
}
test('插件和侧栏使用英文名并保留原标识', () => {
  assert.equal(manifest.name, 'Orca WeCom Bridge');
  assert.equal(`${manifest.publisher}.${manifest.id}`, 'tellok.wecom-bridge');
  const panel = manifest.contributes.panels.find((item) => item.id === 'wecom-bridge');
  assert.equal(panel?.title, manifest.name);
});
test('输入未确认时提示检查英文名面板', async () => {
  const { start, sent } = rig();
  const r = start({
    send: async () => {
      throw Error('发送失败');
    },
  });
  await assert.rejects(r.receive(body), /发送失败/);
  assert.deepEqual(sent, [[body.chatid, '暂时无法确认输入，请检查「Orca WeCom Bridge」面板。']]);
});
test('并发首条、重复回调和进行中插入都复用同一会话', async () => {
  const { start, calls } = rig(),
    r = start();
  await Promise.all([r.receive(body), r.receive(body), r.receive({ ...body, msgid: '2', from: { userid: 'other' } })]);
  assert.deepEqual(
    calls.map((x) => x[0]),
    ['id1', 'id1'],
  );
});
test('跨重启不重发，超过 100 条工具调用，跳过中间片段和本机私有轮次', async () => {
  const { start, calls, rows, fail, sent } = rig();
  let r = start();
  await r.receive(body);
  const turn = { kind: 'turn', opener: 'p', id: 't', state: 'running', ordinal: 2 };
  const line = { kind: 'message', role: 'assistant', parent: 't', id: 'm', ordinal: 3, text: '第一段' };
  rows.push({ role: 'user', id: 'p', text: calls[0][1], ordinal: 1 }, turn, line);
  await r.poll();
  assert.equal(sent.length, 0);
  rows.push(...Array.from({ length: 150 }, (_, i) => ({ kind: 'tool', parent: 't', text: 'private', ordinal: 4 + i })));
  await r.poll();
  assert.equal(sent.length, 1);
  rows.push(
    { ...line, id: 'final', text: '完成', ordinal: 155 },
    { ...line, id: 'other', parent: 'other', text: 'private', ordinal: 156 },
  );
  turn.state = 'completed';
  fail(true);
  await r.poll();
  r = start();
  await r.restore();
  fail(false);
  await r.poll();
  await r.poll();
  assert.deepEqual(
    sent.map((x) => x[1]),
    ['第一段'],
  );
  await r.receive({ ...body, msgid: '2' });
  assert.equal(calls[1][0], 'id1');
  assert.equal(outputs(rows, []).result.length, 0);
});
test('中文与表情按字节分段且不截断', () => {
  const text = '长文🌟'.repeat(6000);
  assert.equal(split(text).join(''), text);
  assert.ok(split(text).every((t) => Buffer.byteLength(t) <= 18000));
});
test('引用和混合图片，拒绝符号链接，上传到原会话', async (t) => {
  const taskId = randomUUID(),
    out = folder(taskId);
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  const fixture = imageFixture('https://example.qq.com/x');
  const b = {
    ...body,
    mixed: { msg_item: [{ text: { content: '看图' } }] },
    quote: { image: fixture.image },
  };
  const buffer = png;
  const ws = {
    uploadMedia: async () => ({ media_id: 'media' }),
    sendMediaMessage: async (...a) => assert.deepEqual(a, ['room', 'image', 'media']),
  };
  assert.equal(parts(b).length, 2);
  assert.match(await prompt(ws, b, taskId, { request: fixture.request }), /1.png/);
  await writeFile(join(out, 'ok.png'), buffer);
  await symlink('ok.png', join(out, 'link.png'));
  assert.deepEqual(await images(taskId), ['ok.png']);
  await assert.rejects(upload(ws, 'room', taskId, 'link.png'));
  await upload(ws, 'room', taskId, 'ok.png');
});
test('未给群名时可以补录且重启后仍复用原会话', async () => {
  const { start, calls } = rig();
  const r = start();
  await r.receive({ ...body, chatname: '' });
  const [{ value }] = await r.groups();
  await r.rename(value, '产品组');
  const next = start();
  await next.restore();
  await next.receive({ ...body, msgid: 'next' });
  assert.equal((await next.groups())[0].label, '企业微信-产品组-678abc');
  assert.equal(calls[1][0], calls[0][0]);
});
test('慢任务只提醒一次，完成后不再发送处理中', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const { start, calls, sent, rows } = rig(),
    r = start();
  await r.receive(body);
  t.mock.timers.tick(2999);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1200000);
  assert.equal(sent.length, 1);
  rows.push(
    { role: 'user', id: 'u', ordinal: 1, text: calls[0][1] },
    { kind: 'turn', ordinal: 2, id: 't', opener: 'u', state: 'completed' },
    { kind: 'message', role: 'assistant', ordinal: 3, id: 'a', parent: 't', text: '已完成' },
  );
  await r.poll();
  assert.equal(sent[1][1], '已完成');
  t.mock.timers.tick(5000);
  assert.equal(sent.length, 2);
});
test('相同内容的不同输出都需要交付，共享轮次只发一次', async () => {
  const { start, calls, sent, rows } = rig(),
    r = start();
  await r.receive(body);
  await r.receive({ ...body, msgid: '2' });
  const msg = { kind: 'message', role: 'assistant', parent: 't', text: '相同内容' };
  rows.push(
    { role: 'user', id: 'u', text: calls[0][1], ordinal: 1 },
    { kind: 'turn', id: 't', opener: 'u', state: 'completed', ordinal: 2 },
    { ...msg, id: '1', ordinal: 3 },
    { role: 'user', id: 'v', text: calls[1][1], ordinal: 4 },
    { ...msg, id: '2', ordinal: 5 },
  );
  await r.poll();
  await r.poll();
  assert.equal(sent.length, 2);
  assert.deepEqual(r.status(), []);
});

const worker = { address: 'worker-address', orcaSessionId: 'child' };
function notice(id, dispatchId, ordinal, party = worker) {
  const text = JSON.stringify({ dispatchId, outcome: 'succeeded' });
  return {
    kind: 'message',
    role: 'user',
    id,
    ordinal,
    text,
    origin: {
      kind: 'agent',
      senders: [{ relation: 'worker', party }],
      orchestration: {
        message: 'mail-notice',
        dispatchId: null,
        messages: [{ from: party.address, content: { payload: [0, text.length] } }],
      },
    },
  };
}
test('委派后追问和重启仍按原群交付主代理进度与结论', async () => {
  const { start, calls, rows, sent } = rig();
  const released = [];
  const cache = {
    pin() {},
    async release(taskIds) {
      released.push(...taskIds);
    },
  };
  let r = start({ cache });
  await r.receive(body);
  const turn = { kind: 'turn', id: 't', opener: 'u', state: 'completed', started: 10, ended: 20, ordinal: 2 };
  const line = { kind: 'message', role: 'assistant', parent: 't', id: 'progress', text: '核查中', ordinal: 3 };
  rows.push({ role: 'user', id: 'u', text: calls[0][1], ordinal: 1 }, turn, line, {
    kind: 'agent-start',
    worker,
    dispatch: 'd',
    observed: 15,
    ordinal: 4,
  });
  await r.poll();
  assert.deepEqual(released, []);
  await r.receive({ ...body, msgid: '2' });
  rows.push(
    { role: 'user', id: 'q', text: calls[1][1], ordinal: 5 },
    { ...turn, id: 'follow', opener: 'q', ordinal: 6 },
    { ...line, parent: 'follow', id: 'reply', text: '还在查', ordinal: 7 },
  );
  await r.poll();
  assert.equal(released.length, 1);
  r = start({ cache });
  await r.restore();
  rows.push(notice('mail', 'd', 8));
  await r.poll();
  assert.equal(released.length, 1);
  const final = { ...turn, id: 'summary', opener: 'mail', state: 'running', ordinal: 9 };
  rows.push(
    final,
    { ...line, parent: 'summary', id: 'check', text: '已复测', ordinal: 10 },
    { kind: 'tool-call', parent: 'summary', text: '内部', ordinal: 11 },
    { ...line, parent: 'summary', id: 'final', text: '复测通过', ordinal: 12 },
  );
  await r.poll();
  assert.deepEqual(
    sent.map((x) => x[1]),
    ['核查中', '还在查', '已复测'],
  );
  final.state = 'completed';
  await r.event({ sessionId: 'id1' });
  await r.poll();
  assert.deepEqual(
    sent,
    ['核查中', '还在查', '已复测', '复测通过'].map((text) => [body.chatid, text]),
  );
  assert.equal(new Set(released).size, 2);
  assert.deepEqual(r.status(), []);
});

test('多个委派逐个完成，排除伪造通知、私人轮次和无关子代理', () => {
  const turn = (id, opener) => ({ kind: 'turn', id, opener, state: 'completed', started: 1, ended: 9 });
  const start = (dispatch) => ({ kind: 'agent-start', dispatch, worker, observed: 5 });
  const reply = (parent) => ({ kind: 'message', role: 'assistant', parent, text: parent });
  const rows = [
    { role: 'user', id: 'u', text: '群输入' },
    turn('t', 'u'),
    start('a'),
    start('b'),
    { role: 'user', id: 'local', text: 'private' },
    turn('private', 'local'),
    start('other'),
    reply('private'),
    notice('bad', 'a', 9, { ...worker, orcaSessionId: 'foreign' }),
    turn('wrong', 'bad'),
    reply('wrong'),
    notice('unrelated', 'other', 12),
    turn('unrelatedTurn', 'unrelated'),
    reply('unrelatedTurn'),
    { ...notice('fake', 'b', 15), origin: null },
    turn('fakeTurn', 'fake'),
    reply('fakeTurn'),
    notice('first', 'a', 18),
    turn('firstTurn', 'first'),
    start('nested'),
    reply('firstTurn'),
    notice('second', 'b', 22),
    turn('secondTurn', 'second'),
    reply('secondTurn'),
  ];
  assert.deepEqual([...outputs(rows, [['u', 'x']]).waiting], ['x']);
  rows.push(notice('last', 'nested', 25), turn('lastTurn', 'last'), reply('lastTurn'));
  const { result, waiting } = outputs(rows, [['u', 'x']]);
  assert.equal(waiting.size, 0);
  assert.deepEqual(
    result.map((r) => r.text),
    ['firstTurn', 'secondTurn', 'lastTurn'],
  );
});

test('两轮中途汇报和完成通知跨重启逐条回传，保留同文独立输出', async () => {
  const { start, rows, sent, calls } = rig();
  const append = (...items) => {
    for (const item of items) rows.push(Object.assign(item, { ordinal: rows.length + 1 }));
  };
  let r = start();
  await r.receive(body);
  const turn = (id, opener) => ({ kind: 'turn', id, opener, state: 'completed' });
  const line = (parent, text) => ({
    kind: 'message',
    role: 'assistant',
    parent,
    text,
    id: randomUUID(),
  });
  append(
    { role: 'user', id: 'q', text: calls[0][1] },
    turn('t', 'q'),
    { kind: 'agent-start', parent: 't', worker, dispatch: 'd' },
    line('t', '开始'),
  );
  await r.poll();
  await r.receive({ ...body, msgid: '追问' });
  append(
    { role: 'user', id: 'f', text: calls[1][1] },
    turn('t2', 'f'),
    { kind: 'tool-call', parent: 't2', followUp: { dispatch: 'd', worker } },
    line('t2', '已追加'),
  );
  await r.poll();
  for (const id of ['a', 'b']) {
    const update = notice(id, 'd', rows.length);
    update.text = '内部汇报';
    update.origin.orchestration.messages = [{ from: worker.address, messageId: id, content: {} }];
    update.mail = [{ id, type: 'status', address: worker.address, child: worker.orcaSessionId, dispatch: 'd' }];
    append(update);
    await r.poll();
    const current = turn('turn' + id, id);
    current.state = 'running';
    append(current);
    append(line(current.id, '核查中'));
    await r.poll();
    assert.notEqual(sent.at(-1)[1], '核查中');
    append({ kind: 'tool-call', parent: current.id });
    await r.poll();
    assert.equal(sent.at(-1)[1], '核查中');
    append(line(current.id, 'Viewed image'));
    append(line(current.id, '阶段' + id));
    current.state = 'completed';
    await Promise.all([r.poll(), r.event({ sessionId: 'id1' })]);
    r = start();
    await r.restore();
    await r.poll();
    assert.ok(r.status().length);
  }
  append(notice('done', 'd', rows.length));
  await r.poll();
  assert.ok(r.status().length);
  append(turn('final', 'done'), line('final', '结束'));
  await r.poll();
  await r.poll();
  assert.deepEqual(
    sent,
    ['开始', '已追加', '核查中', '阶段a', '核查中', '阶段b', '结束'].map((text) => [body.chatid, text]),
  );
  assert.deepEqual(r.status(), []);
});

test('进度与另一委派完成合并时只回传一次，未知回执隔离且不阻止最后结论', async () => {
  const { start, calls, rows } = rig();
  const attempts = [];
  const make = () =>
    start({
      ws: {
        sendMessage: async (_, b) => {
          attempts.push(b.markdown.content);
          if (b.markdown.content === '合并进度') throw Error('ack timeout');
        },
      },
    });
  let r = make();
  await r.receive(body);
  const mixed = notice('mixed', 'a', 5);
  mixed.origin.orchestration.messages.push({ messageId: 'second', from: worker.address, content: {} });
  mixed.mail = [
    null,
    { id: 'second', type: 'status', address: worker.address, child: worker.orcaSessionId, dispatch: 'b' },
  ];
  rows.push(
    { role: 'user', text: calls[0][1], id: 'q', ordinal: 1 },
    { kind: 'turn', id: 't', opener: 'q', state: 'completed', ordinal: 2 },
    { kind: 'agent-start', parent: 't', dispatch: 'a', worker, ordinal: 3 },
    { kind: 'agent-start', parent: 't', dispatch: 'b', worker, ordinal: 4 },
    mixed,
    { kind: 'turn', id: 'm', opener: 'mixed', state: 'completed', ordinal: 6 },
    { kind: 'message', id: 'progress', parent: 'm', role: 'assistant', text: '合并进度', ordinal: 7 },
  );
  await r.poll();
  r = make();
  await r.restore();
  await r.poll();
  rows.push(
    notice('finished', 'b', 8),
    { kind: 'turn', id: 'end', opener: 'finished', state: 'completed', ordinal: 9 },
    { kind: 'message', id: 'reply', parent: 'end', role: 'assistant', text: '最终结论', ordinal: 10 },
  );
  await r.poll();
  await r.poll();
  assert.deepEqual(attempts, ['合并进度', '最终结论']);
  assert.deepEqual(r.status(), []);
});

test('恢复旧群只改名一次，跳过关闭会话并保留手工标题和原记录', async () => {
  const prefix = 'room-' + hash(bot.id, 'a') + '-';
  const old = {
    group: true,
    target: '12345678abc',
    title: '企业微信-群聊-12345678',
    jobs: [],
    seen: ['before'],
    sent: ['ok'],
  };
  const rooms = new Map(['closed', 'manual', 'alias', 'auto'].map((id) => [prefix + id, { ...old, id, key: id }]));
  const alias = rooms.get(prefix + 'alias');
  alias.alias = '产品-组';
  alias.title = '企业微信-产品-组-12345678';
  const renamed = [];
  const call = async (...args) => {
    if (args[0] === 'bot')
      return {
        chats: [...rooms.values()].map((r) => ({
          id: r.id,
          closed: r.id === 'closed',
          title: r.id === 'manual' ? '手动名称' : r.title,
        })),
      };
    renamed.push(args);
  };
  const start = () =>
    bridge({
      bot,
      account: 'a',
      storage: { get: (k) => structuredClone(rooms.get(k)), set: (k, v) => rooms.set(k, v), keys: () => rooms.keys() },
      ensure: (b, r, _, previous) => ensureRoom(b, r, call, previous),
    });
  await start().restore();
  const next = start();
  await next.restore();
  assert.deepEqual(
    renamed,
    [
      ['manual', '手动名称'],
      ['alias', '产品-组'],
      ['auto', '群聊'],
    ].map(([id, name]) => ['chat', 'rename', '--session', id, '--name', '企业微信-' + name + '-678abc']),
  );
  assert.deepEqual(rooms.get(prefix + 'auto'), {
    ...old,
    deliveryVersion: 1,
    sent: [],
    outbox: [],
    replayInputs: [],
    key: 'auto',
    id: 'auto',
    title: '企业微信-群聊-678abc',
    named: '企业微信-群聊-678abc',
  });
  assert.equal(rooms.get(prefix + 'closed').title, old.title);
  assert.equal(rooms.get(prefix + 'manual').alias, '手动名称');
  assert.equal((await next.groups()).find((x) => x.value === 'alias').label, '企业微信-产品-组-678abc');
});

async function inlineJobs(shared) {
  const { start, jobs, calls, rows, sent } = rig();
  const media = [],
    events = [];
  const make = () =>
    start({
      files: images,
      log: (_, event) => events.push(event),
      ws: {
        sendMessage: async (_, m) => sent.push(m.markdown.content),
        uploadMedia: async (buf) => ({ media_id: buf.at(-1) }),
        sendMediaMessage: async (...args) => media.push(args),
      },
    });
  const r = make();
  await r.receive(body);
  await r.receive({ ...body, msgid: '2' });
  const taskIds = calls.map(([, text]) => text.slice(0, 36));
  const add = (row) => rows.push({ ...row, ordinal: rows.length + 1 });
  const turn = (id, opener, state = 'completed') => add({ kind: 'turn', id, opener, state, outcome: 'success' });
  const other = { address: 'another', orcaSessionId: 'another-id' };
  add({ kind: 'message', role: 'user', id: 'a', text: calls[0][1] });
  turn('root', 'a');
  add({ kind: 'tool-call', parent: 'root', followUp: { worker, dispatch: 'first' } });
  add({ kind: 'message', role: 'user', id: 'b', parent: 'root', text: calls[1][1] });
  add({
    kind: 'tool-call',
    parent: 'root',
    followUp: shared ? { worker, dispatch: 'first' } : { worker: other, dispatch: 'second' },
  });
  add({ kind: 'message', role: 'assistant', parent: 'root', id: 'progress', text: '开始处理' });
  const finish = (first, state) => {
    const d = first ? 'first' : 'second';
    add(notice('n' + d, d, 0, first ? worker : other));
    turn('t' + d, 'n' + d, state);
    add({ kind: 'message', role: 'assistant', parent: 't' + d, id: 'm' + d, text: d });
  };
  return { make, jobs, r, taskIds, media, events, finish, rows, sent };
}

test('同轮追问共享委派时保留两个任务目录，重启后五张图只交付一次', async (t) => {
  const { make, r, taskIds, media, events, finish, rows, sent } = await inlineJobs(true);
  await r.poll();
  assert.ok(events.includes('input.inline') && events.includes('delegation.inline_retained'));
  assert.ok(!events.includes('input.finished'));
  const router = make();
  await router.restore();
  finish(true, 'running');
  await router.poll();
  const taskId = taskIds[1],
    out = folder(taskId);
  await mkdir(out, { recursive: true });
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  for (let i = 1; i <= 5; i++) {
    const name = i + '.png';
    await writeFile(join(out, name), Buffer.concat([png, Buffer.from([i])]));
  }
  await router.poll();
  assert.deepEqual(media, []);
  rows.at(-2).state = 'completed';
  const next = make();
  await next.restore();
  await next.poll();
  await next.poll();
  assert.deepEqual(
    media,
    [1, 2, 3, 4, 5].map((id) => [body.chatid, 'image', id]),
  );
  assert.deepEqual(sent, ['开始处理', 'first']);
  assert.deepEqual(next.status(), []);
  assert.equal(events.filter((e) => e === 'input.finished').length, 2);
});

for (const first of [true, false])
  test('同轮独立委派先完成第' + (first ? '一' : '二') + '项时互不阻塞且重启不串发', async () => {
    const { make, jobs, r, taskIds, finish, rows, sent } = await inlineJobs(false);
    const index = first ? 0 : 1;
    assert.deepEqual(
      outputs(rows, [
        ['a', taskIds[0]],
        ['b', taskIds[1]],
      ]).waiting,
      new Set(taskIds),
    );
    assert.equal(
      outputs(rows, [
        ['a', taskIds[0]],
        ['b', taskIds[1]],
      ]).result[0].taskId,
      taskIds[1],
    );
    finish(first);
    finish(!first, 'running');
    await r.poll();
    const next = make();
    await next.restore();
    assert.deepEqual(
      jobs().map((j) => j.taskId),
      [taskIds[1 - index]],
    );
    rows.at(-2).state = 'completed';
    await next.poll();
    assert.deepEqual(sent, ['开始处理', first ? 'first' : 'second', first ? 'second' : 'first']);
    assert.deepEqual(next.status(), []);
  });

test('没有父轮次或独立开场的游离输入不按序号清理', async () => {
  const { start, jobs, calls, rows } = rig(),
    r = start();
  await r.receive(body);
  await r.receive({ ...body, msgid: '2' });
  rows.push(
    { role: 'user', id: 'x', text: calls[0][1], ordinal: 1 },
    { role: 'user', id: 'y', text: calls[1][1], ordinal: 2 },
    { kind: 'turn', id: 'root', opener: 'y', state: 'completed', ordinal: 3 },
    { kind: 'message', role: 'assistant', parent: 'root', text: '完成', ordinal: 4 },
  );
  await r.poll();
  assert.deepEqual(
    jobs().map((j) => j.input),
    ['orca:0'],
  );
});
