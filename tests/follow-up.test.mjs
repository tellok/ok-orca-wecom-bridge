import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { correlateSends, correlateMail } from '../src/journal.mjs';
import { outputs } from '../src/session.mjs';

const session = randomUUID(),
  worker = { address: 'worker', orcaSessionId: 'child' };
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = join(dir, 'test.db');
  execFileSync('/usr/bin/sqlite3', [
    db,
    `
 CREATE TABLE dispatch_contexts(id,creator_orca_session_id,assignee_handle,assignee_orca_session_id,follow_up_of_dispatch_id,created_at);
 CREATE TABLE messages(id,from_handle,to_handle,created_at);
 INSERT INTO dispatch_contexts VALUES('ctx_new','${session}','worker','child','ctx_old','1970-01-01 00:00:10');
 INSERT INTO messages VALUES('msg_one','orca_session_id:${session}','dispatch:ctx_new','1970-01-01 00:00:20'),
 ('msg_other','orca_session_id:other','dispatch:ctx_new','1970-01-01 00:00:20');`,
  ]);
  return db;
}
function round(taskId, start, target, receipt) {
  return [
    { kind: 'message', id: 'q' + taskId, role: 'user', text: '提问' },
    { kind: 'turn', id: taskId, opener: 'q' + taskId, state: 'completed', started: start, ended: start + 2000 },
    {
      kind: 'tool-call',
      parent: taskId,
      state: 'completed',
      observed: start + 100,
      command: "orca orchestration send --to 'dispatch:" + target + "'",
      receipt,
    },
    { kind: 'message', role: 'assistant', parent: taskId, text: '进度' + taskId },
  ];
}
const first = () =>
  round('a', 10000, 'ctx_old', 'delivery=follow_up followUpOf=ctx_old dispatchId=ctx_new taskId=task_1');
const second = () => round('b', 20000, 'ctx_new', 'messageId=msg_one\n');
const text = JSON.stringify({ dispatchId: 'ctx_new', outcome: 'succeeded' });
const mail = {
  kind: 'message',
  id: 'mail',
  role: 'user',
  text,
  origin: {
    kind: 'agent',
    senders: [{ relation: 'worker', party: worker }],
    orchestration: { message: 'mail-notice', messages: [{ from: 'worker', content: { payload: [0, text.length] } }] },
  },
};
const final = [
  { kind: 'turn', id: 'end', opener: 'mail', state: 'completed' },
  { kind: 'message', role: 'assistant', parent: 'end', text: '结论' },
];
test('追加委派与进行中追问共同等待，重读只匹配一次结论', async (t) => {
  const rows = [...first(), ...second()];
  await correlateSends(rows, session, await fixture(t));
  const replay = () =>
    outputs(
      rows,
      ['a', 'b'].map((x) => ['q' + x, x]),
    );
  assert.deepEqual(replay().waiting, new Set(['a', 'b']));
  rows.push(mail);
  assert.equal(replay().waiting.size, 2);
  rows.push(...final);
  for (let i = 0; i < 2; i++) {
    assert.equal(replay().waiting.size, 0);
    assert.deepEqual(
      replay().result.map((r) => r.text),
      ['进度a', '进度b', '结论'],
    );
  }
});
test('仅有消息回执时恢复关联并拒绝错误子会话', async (t) => {
  const rows = second();
  await correlateSends(rows, session, await fixture(t));
  const wrong = structuredClone(mail);
  wrong.origin.senders[0].party.orcaSessionId = 'other';
  assert.ok(
    outputs(
      [...rows, wrong, ...final],
      ['b'].map((x) => ['q' + x, x]),
    ).waiting.has('b'),
  );
  assert.deepEqual(
    outputs(
      [...rows, mail, ...final],
      ['b'].map((x) => ['q' + x, x]),
    ).result.map((r) => r.text),
    ['进度b', '结论'],
  );
});
test('拒绝跨会话消息、过期回执、错误目标和正文伪造', async (t) => {
  const rows = second(),
    tool = rows[2];
  rows.push(
    { ...tool, receipt: 'messageId=msg_other' },
    { ...tool, observed: 21500 },
    { ...tool, command: 'orca orchestration send --to dispatch:ctx_other' },
    { ...tool, kind: 'message', role: 'assistant' },
  );
  rows.splice(2, 1);
  await correlateSends(rows, session, await fixture(t));
  assert.ok(rows.every((r) => !r.followUp));
});

async function mailDatabase(t) {
  const db = await fixture(t);
  execFileSync('/usr/bin/sqlite3', [
    db,
    `
 ALTER TABLE messages ADD COLUMN run_id;
 ALTER TABLE messages ADD COLUMN type;
 ALTER TABLE dispatch_contexts ADD COLUMN run_id;
 UPDATE dispatch_contexts SET run_id='r';
 CREATE TABLE message_dispatch_provenance(message_id,dispatch_id);
 INSERT INTO messages(id,from_handle,to_handle,run_id,type) VALUES
 ('msg_status','worker','run:r','r','status'),
 ('msg_question','dispatch:ctx_new','run:r','r','question'),
 ('msg_done','worker','run:r','r','worker_done'),
 ('msg_escalation','worker','run:r','r','escalation');
 INSERT INTO message_dispatch_provenance SELECT id,'ctx_new' FROM messages WHERE run_id='r';`,
  ]);
  return db;
}
function numbered(type, outcome) {
  const row = structuredClone(mail);
  const alias = type === 'question';
  const from = alias ? 'dispatch:ctx_new' : 'worker';
  row.text = outcome ? JSON.stringify({ dispatchId: 'ctx_new', outcome }) : '内部消息';
  if (alias) row.origin.senders = [{ party: { ...worker, address: from } }];
  row.origin.orchestration.mailbox = 'run:r';
  row.origin.orchestration.messages = [
    { from, runId: 'r', messageId: 'msg_' + type, content: outcome ? { payload: [0, row.text.length] } : {} },
  ];
  return row;
}
async function match(db, row, creator = session) {
  const rows = [...first(), row, ...final];
  await correlateSends(rows, session, db);
  await correlateMail(rows, creator, db);
  return outputs(
    rows,
    ['a'].map((x) => ['q' + x, x]),
  );
}
test('按调度库核实无载荷进度、委派地址提问和带载荷升级，均继续等待', async (t) => {
  const db = await mailDatabase(t);
  for (const row of [numbered('status'), numbered('question'), numbered('escalation', 'failed')]) {
    const o = await match(db, row);
    assert.deepEqual(
      o.result.map((r) => r.text),
      ['进度a', '结论'],
    );
    assert.ok(o.waiting.has('a'));
  }
});
test('拒绝跨会话、错误收件箱、错误子代理和混入未知来源的通知', async (t) => {
  const db = await mailDatabase(t);
  const mailbox = numbered('status'),
    child = numbered('question'),
    mixed = numbered('status');
  mailbox.origin.orchestration.mailbox = 'run:other';
  child.origin.senders[0].party.orcaSessionId = 'other';
  mixed.origin.orchestration.messages.push({ messageId: 'msg_unknown', from: 'worker', runId: 'r' });
  for (const o of [
    await match(db, numbered('status'), randomUUID()),
    await match(db, mailbox),
    await match(db, child),
    await match(db, mixed),
  ]) {
    assert.deepEqual(
      o.result.map((r) => r.text),
      ['进度a'],
    );
    assert.ok(o.waiting.has('a'));
  }
});
test('已验证的成功、失败、取消及中断均回传主代理结论并结束等待', async (t) => {
  const db = await mailDatabase(t);
  for (const outcome of ['succeeded', 'failed', 'cancelled', 'interrupted']) {
    const o = await match(db, numbered('done', outcome));
    assert.deepEqual(
      o.result.map((r) => r.text),
      ['进度a', '结论'],
    );
    assert.equal(o.waiting.size, 0);
  }
});
test('重新打开委派和启动事件合并，进度轮次继续委派时保留后续任务', async (t) => {
  const rows = first();
  rows[2].receipt = rows[2].receipt.replace('follow_up', 'reopened');
  const db = await mailDatabase(t);
  await correlateSends(rows, session, db);
  assert.equal(rows[2].followUp.dispatch, 'ctx_new');
  const progress = numbered('status');
  progress.id = 'p';
  rows.push(
    { kind: 'agent-start', dispatch: 'ctx_new', worker, parent: 'a' },
    progress,
    { kind: 'turn', id: 'pt', opener: 'p', state: 'completed' },
    { kind: 'agent-start', dispatch: 'ctx_next', worker, parent: 'pt' },
    numbered('done', 'succeeded'),
    ...final,
  );
  await correlateMail(rows, session, db);
  assert.ok(
    outputs(
      rows,
      ['a'].map((x) => ['q' + x, x]),
    ).waiting.has('a'),
  );
  const next = structuredClone(mail);
  next.id = 'next';
  next.text = next.text.replace('ctx_new', 'ctx_next');
  next.origin.orchestration.messages[0].content.payload[1] = next.text.length;
  rows.push(next, { kind: 'turn', id: 'nextTurn', opener: 'next', state: 'completed' });
  assert.equal(
    outputs(
      rows,
      ['a'].map((x) => ['q' + x, x]),
    ).waiting.size,
    0,
  );
});
