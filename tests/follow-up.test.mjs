import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { correlateSends } from '../src/journal.mjs';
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
function round(token, start, target, receipt) {
  return [
    { kind: 'message', id: 'q' + token, role: 'user', text: '[wecom:' + token + ']' },
    { kind: 'turn', id: token, opener: 'q' + token, state: 'completed', started: start, ended: start + 2000 },
    {
      kind: 'tool-call',
      parent: token,
      state: 'completed',
      observed: start + 100,
      command: "orca orchestration send --to 'dispatch:" + target + "'",
      receipt,
    },
    { kind: 'message', role: 'assistant', parent: token, text: '进度' + token },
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
  const replay = () => outputs(rows, ['a', 'b']);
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
  assert.ok(outputs([...rows, wrong, ...final], ['b']).waiting.has('b'));
  assert.deepEqual(
    outputs([...rows, mail, ...final], ['b']).result.map((r) => r.text),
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
