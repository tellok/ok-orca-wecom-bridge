import { accepted } from './receipt.mjs';
import { imageFixture, png } from './image-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../orca-plugin.json' with { type: 'json' };
import { hash, route, sendNow, ensureRoom } from '../src/session.mjs';
import { bridge, split } from '../src/delivery.mjs';
import { parts, prompt, folder, upload } from '../src/media.mjs';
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
  assert.equal(r({ chattype: 'single', from: { userid: '123456789' } }).title, '企业微信-私聊-23456789');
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
          kind: 'message',
          ...row,
          id: ids.get(row.id) ?? row.id,
          opener: ids.get(row.opener) ?? row.opener,
        }));
      },

      prepare: async (w, b, t) => t + ' ' + b.msgid,
      ...overrides,
    });
  return {
    start,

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
test('输入未确认时仅本机提示，不向群发送错误', async () => {
  const { start, sent } = rig();
  const r = start({
    send: async () => {
      throw Error('发送失败');
    },
  });
  await assert.rejects(r.receive(body), /发送失败/);
  assert.deepEqual(sent, []);
  assert.match(r.status().join(), /输入未确认/);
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
  assert.equal(sent.length, 0);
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
    [],
  );
  await r.receive({ ...body, msgid: '2' });
  assert.equal(calls[1][0], 'id1');
});
test('中文与表情按字节分段且不截断', () => {
  const text = '长文🌟'.repeat(6000);
  assert.equal(split(text).join(''), text);
  assert.ok(split(text).every((t) => Buffer.byteLength(t) <= 18000));
});
test('引用和混合图片，拒绝符号链接，上传到原会话', async (t) => {
  const mediaKey = randomUUID(),
    out = folder(mediaKey);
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
  assert.match(await prompt(ws, b, mediaKey, { request: fixture.request }), /1.png/);
  await writeFile(join(out, 'ok.png'), buffer);
  await symlink('ok.png', join(out, 'link.png'));

  await assert.rejects(upload(ws, 'room', mediaKey, 'link.png'));
  await upload(ws, 'room', mediaKey, 'ok.png');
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
test('共享轮次中相同内容的普通输出均不交付', async () => {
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
  assert.equal(sent.length, 0);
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
      ['alias', '产品-组'],
      ['auto', '群聊'],
    ].map(([id, name]) => ['chat', 'rename', '--session', id, '--name', '企业微信-' + name + '-678abc']),
  );
  assert.deepEqual(rooms.get(prefix + 'auto'), {
    group: true,
    target: old.target,
    seen: old.seen,
    deliveryVersion: 2,
    inputs: [],
    forwarded: [],
    since: rooms.get(prefix + 'auto').since,
    key: 'auto',
    id: 'auto',
    title: '企业微信-群聊-678abc',
    named: '企业微信-群聊-678abc',
  });
  assert.equal(rooms.get(prefix + 'closed').title, old.title);
  assert.equal(rooms.get(prefix + 'manual').title, '手动名称');
  assert.equal(rooms.get(prefix + 'manual').alias, '手动名称');
  assert.equal((await next.groups()).find((x) => x.value === 'alias').label, '企业微信-产品-组-678abc');
});
