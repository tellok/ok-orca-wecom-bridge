import test from 'node:test';
import assert from 'node:assert/strict';
import { synchronizer } from '../src/schedules.mjs';
import { deliveryRule } from '../src/policy.mjs';
import { defaults } from '../src/notifications.mjs';
import { prompt, folder } from '../src/media.mjs';
import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
const business = '任务内容 private\n只在工作日运行。\nNO_REPLY\n';
function setup() {
  const task = {
    id: 'example',
    prompt: business,
    updatedAt: 1,
    bot: { botId: 'bot', runsIn: 'chat', chat: { sessionId: 'session' } },
    rrule: '0 10 * * *',
  };
  const state = {
    tasks: [task],
    rooms: [{ id: 'session', flags: { ...defaults } }],
    chats: [{ id: 'session' }],
    edits: [],
    logs: [],
    alive: true,
  };
  const call = async (area, op, ...args) => {
    if (area === 'bot') return { chats: state.chats };
    if (op === 'list') return { automations: structuredClone(state.tasks) };
    const t = state.tasks.find((x) => x.id === args[0]);
    if (op === 'show') {
      state.show?.(t);
      return { automation: structuredClone(t) };
    }
    assert.equal(op, 'edit');
    assert.equal(args.length, 3);
    assert.equal(args[1], '--prompt');
    if (state.fail) throw Error('private');
    state.edits.push(args[0]);
    if (!state.ignore) t.prompt = args[2];
    return {};
  };
  const create = () =>
    synchronizer({
      bot: { id: 'bot' },
      router: { bindings: async () => state.rooms },
      alive: () => state.alive,
      call,
      log: (level, event) => state.logs.push(event),
    });
  return { task, state, create, ...create() };
}
test('入站与定时任务共用四工具说明，原业务前缀逐字保留，重启并发幂等', async (t) => {
  const { task, state, create, sync } = setup();
  const key = randomUUID();
  t.after(() => rm(dirname(folder(key)), { force: true, recursive: true }));
  const text = await prompt({}, { from: { userid: 'u' }, msgtype: 'text', text: { content: 'test' } }, key);
  assert.ok(text.includes(deliveryRule));
  for (const k of ['text', 'progress', 'image', 'file']) assert.ok(deliveryRule.includes('wecom_send_' + k));
  await Promise.all([sync(), sync(), sync()]);
  await create().sync();
  assert.ok(task.prompt.startsWith(business + '\n\n') && task.prompt.includes(deliveryRule));
  assert.equal(state.edits.length, 1);
});
test('周期发现新任务，业务区修改保留，解绑只删除托管段', async () => {
  const { task, state, sync } = setup();
  state.tasks = [];
  await sync();
  state.tasks.push(task);
  await sync();
  task.prompt = '新增' + task.prompt + '尾注';
  await sync();
  await sync(true);
  assert.equal(task.prompt, '新增' + business + '尾注');
  assert.equal(state.edits.length, 3);
});
for (const [field, label] of Object.entries({
  start: '开始',
  progress: '公开进度',
  final: '处理结果',
  unchanged: '无变化简报',
}))
  test('按群同步通知偏好 ' + field, async () => {
    const { task, state, sync } = setup();
    await sync();
    state.rooms[0].flags[field] = false;
    await sync();
    assert.ok(task.prompt.includes(label + '关闭'));
    assert.equal(task.prompt.split(deliveryRule).length, 2);
    state.rooms[0].flags.enabled = false;
    await sync();
    assert.equal(task.prompt, business);
  });
test('跳过其他 Bot、其他群、Home、已关闭会话、新会话与纯事件任务', async () => {
  const { task, state, sync } = setup();
  for (const modify of [
    (x) => (x.bot.botId = 'other'),
    (x) => (x.bot.chat.sessionId = 'other'),
    (x) => (x.bot.runsIn = 'new'),
    (x) => (x.rrule = null),
    (x) => (x.rrule = 'none'),
  ]) {
    const t = structuredClone(task);
    modify(t);
    state.tasks = [t];
    await sync();
  }
  state.tasks = [task];
  state.chats[0].home = true;
  await sync();
  state.chats[0].home = false;
  state.chats[0].closed = true;
  await sync();
  assert.deepEqual(state.edits, []);
});
test('任务移出绑定群恢复业务原文', async () => {
  const { task, sync } = setup();
  await sync();
  task.bot.chat.sessionId = 'other';
  await sync();
  assert.equal(task.prompt, business);
});
test('托管段被手改、重复或提示截断时拒绝覆盖', async () => {
  const { task, state, sync } = setup();
  await sync();
  const old = task.prompt;
  task.prompt = old.replace(deliveryRule, 'private');
  assert.equal(await sync(), false);
  task.prompt = old + old;
  assert.equal(await sync(), false);
  task.prompt = business;
  task.promptTruncated = true;
  assert.equal(await sync(), false);
  assert.equal(state.edits.length, 1);
});
test('写前重读发现业务并发编辑，保留新值', async () => {
  const { task, state, sync } = setup();
  state.show = (t) => (t.prompt = '并发编辑');
  assert.equal(await sync(), false);
  assert.equal(task.prompt, '并发编辑');
  assert.deepEqual(state.edits, []);
  assert.ok(state.logs.includes('schedule.changed'));
});
test('写入失败与回读不一致可诊断，恢复后同步，不记录原文', async () => {
  const { task, state, sync, warning } = setup();
  state.fail = true;
  assert.equal(await sync(), false);
  state.fail = false;
  state.ignore = true;
  assert.equal(await sync(), false);
  assert.ok(warning());
  state.ignore = false;
  assert.equal(await sync(), true);
  assert.equal(warning(), '');
  assert.ok(task.prompt.includes(deliveryRule));
  assert.doesNotMatch(JSON.stringify(state.logs), /private|example|session/);
});

test('群提及在正文前要求先发首句原文再执行，私聊和定时不注入', async (t) => {
  const key = randomUUID();
  t.after(() => rm(dirname(folder(key)), { force: true, recursive: true }));
  const input = { from: { userid: 'u' }, msgtype: 'text', text: { content: '请排查标题栏' } };
  const group = await prompt({}, { ...input, chattype: 'group' }, key);
  const rule =
    /每次群 @（包括同轮追加）.*第一项操作必须调用 wecom_send_progress.*第一句公开处理计划原文.*再查资料、执行命令或委派.*只调用一次 wecom_send_text/;
  assert.match(group.split('【本次消息】')[0], rule);
  assert.ok(group.includes('【本次消息】') && group.includes(input.text.content));
  assert.doesNotMatch(await prompt({}, { ...input, chattype: 'single' }, key), /每次群 @/);
  const { task, sync } = setup();
  await sync();
  assert.ok(task.prompt.includes(deliveryRule));
  assert.doesNotMatch(task.prompt, /每次群 @/);
});

test('私聊与群聊按原发件人提问和续办，排除代答且不影响定时授权', async (t) => {
  const key = randomUUID();
  t.after(() => rm(dirname(folder(key)), { force: true, recursive: true }));
  for (const chattype of ['group', 'single']) {
    const text = await prompt(
      {},
      {
        chattype,
        from: { userid: 'original' },
        msgtype: 'text',
        text: { content: '发送者 other' },
        quote: { msgtype: 'text', text: { content: '同意' } },
      },
      key,
    );
    const header = text.split('【本次消息】')[0];
    assert.match(
      header,
      /发送者 original.*\n[\s\S]*委派返回.*wecom_send_text.*原发件人提问.*request_user_input.*needs-you --ask/,
    );
    assert.match(header, /暂停依赖答复.*原会话中原发件人.*按答复续办.*他人代答.*追问.*本机权限或安全审批/);
    assert.doesNotMatch(header, /发送者 other/);
    assert.match(header, chattype === 'group' ? /原群 @ 机器人回复/ : /本私聊回复/);
  }
  const { task, sync } = setup();
  await sync();
  assert.doesNotMatch(task.prompt, /原发件人提问|needs-you/);
});
