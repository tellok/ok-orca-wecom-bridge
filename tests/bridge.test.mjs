import test from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../orca-plugin.json' with { type: 'json' };
import { route, outputs, sendNow, ensureRoom } from '../src/session.mjs';
import { bridge, split } from '../src/delivery.mjs';
import { parts, prompt, folder, images, upload } from '../src/media.mjs';
import { randomUUID } from 'node:crypto';
import { rm, writeFile, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const bot = { id: 'bot', workspace: 'w', agent: 'codex' };
const body = { chattype: 'group', chatid: '12345678abc', chatname: '设计', msgid: '1', from: { userid: 'a' } };
test('群名只截短展示 ID，群内共享，跨群、私聊、账号隔离', () => {
  const r = (b) => route(bot, 'a', { ...body, ...b });
  assert.equal(r().title, '企业微信-设计-12345678');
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
        return { requestId: 'r' };
      },
      read: async () => rows,
      files: async () => [],
      prepare: async (w, b, t) => '[wecom:' + t + '] ' + b.msgid,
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
test('跨重启重试，超过 100 条工具调用，跳过中间片段和本机私有轮次', async () => {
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
    ['第一段', '完成'],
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
  const token = randomUUID(),
    out = folder(token);
  t.after(() => rm(dirname(out), { recursive: true, force: true }));
  const b = {
    ...body,
    mixed: { msg_item: [{ text: { content: '看图' } }] },
    quote: { image: { url: 'https://example.qq.com/x', aeskey: 'key' } },
  };
  const buffer = Buffer.from('89504e470d0a1a0a', 'hex');
  const ws = {
    downloadFile: async (u, k) => {
      assert.equal(k, 'key');
      return { buffer };
    },
    uploadMedia: async () => ({ media_id: 'media' }),
    sendMediaMessage: async (...a) => assert.deepEqual(a, ['room', 'image', 'media']),
  };
  assert.equal(parts(b).length, 2);
  assert.match(await prompt(ws, b, token), /1.png/);
  await writeFile(join(out, 'ok.png'), buffer);
  await symlink('ok.png', join(out, 'link.png'));
  assert.deepEqual(await images(token), ['ok.png']);
  await assert.rejects(upload(ws, 'room', token, 'link.png'));
  await upload(ws, 'room', token, 'ok.png');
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
  assert.match((await next.groups())[0].label, /企业微信-产品组-12345678/);
  assert.equal(calls[1][0], calls[0][0]);
});
test('慢任务只提醒一次，完成后不再发送处理中', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { start, calls, sent, rows } = rig(),
    r = start();
  await r.receive(body);
  t.mock.timers.tick(2999);
  assert.equal(sent.length, 0);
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
