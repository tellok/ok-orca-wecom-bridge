import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
export async function journal(id, after = 0) {
  if (!/^[a-f0-9-]{36}$/i.test(id) || !Number.isSafeInteger(after)) throw Error('无效会话');
  const db = join(homedir(), 'Library/Application Support/orca/agent-session-domain.db');
  const { stdout: schema } = await run('/usr/bin/sqlite3', ['-readonly', db, 'PRAGMA table_info(journal_items)']);
  const columns = new Set(schema.split('\n').map((line) => line.split('|')[1]));
  if (
    !'session_id ordinal item_id kind message_role turn_item_id opener_item_id lifecycle_state payload_json root hidden subagent_row'
      .split(' ')
      .every((c) => columns.has(c))
  )
    throw Error('不兼容的 Orca 会话结构');
  const sql = `SELECT ordinal,item_id as id,kind,message_role as role,turn_item_id as parent,
    opener_item_id as opener,lifecycle_state as state,
    CASE WHEN kind='message' THEN json_extract(payload_json,'$.body.blocks') END as blocks,
    CASE WHEN message_role='user' THEN json_extract(payload_json,'$.body.from') END as origin,
    CASE WHEN kind='agent-start' THEN json_extract(payload_json,'$.body.dispatchId') END as dispatch,
    CASE WHEN kind='agent-start' THEN json_extract(payload_json,'$.body.worker.party') END as worker,
    json_extract(payload_json,'$.observedAt') as observed,
    CASE WHEN kind='tool-call' AND lifecycle_state='completed' AND json_extract(payload_json,'$.body.name')='shell'
      AND instr(json_extract(payload_json,'$.body.input.command'),'orchestration send')>0
      THEN substr(json_extract(payload_json,'$.body.input.command'),1,512) END as command,
    CASE WHEN kind='tool-call' AND lifecycle_state='completed'
      THEN substr(json_extract(payload_json,'$.body.output.head'),1,256) END as receipt,
    CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.outcome') END as outcome,
    CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.startedAt') END as started,
    CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.completedAt') END as ended
    FROM journal_items WHERE session_id='${id}' AND ordinal>=${after} AND root=1 AND hidden=0 AND subagent_row=0
    AND (kind IN ('turn','tool-call','tool','agent-start') OR (kind='message' AND message_role IN ('assistant','user')))
    ORDER BY ordinal`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
    maxBuffer: 32e6,
    timeout: 8000,
  });
  const rows = JSON.parse(stdout || '[]').map((row) => ({
    ...row,
    origin: JSON.parse(row.origin || 'null'),
    worker: JSON.parse(row.worker || 'null'),
    text: (JSON.parse(row.blocks || '[]') || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(''),
  }));
  const dispatchDb = join(homedir(), 'Library/Application Support/orca/orchestration.db');
  await correlateSends(rows, id, dispatchDb);
  await correlateMail(rows, id, dispatchDb);
  return rows;
}

// A CLI follow-up can create a dispatch or post a message to a running one.
// Tool output is only a lookup key. Verify ownership independently in Orca.
export async function correlateSends(rows, session, db) {
  if (!/^[a-f0-9-]{36}$/i.test(session)) throw Error('无效会话');
  const candidates = [];
  for (const row of rows) {
    const { command, receipt } = row;
    delete row.command;
    delete row.receipt;
    if (row.kind !== 'tool-call' || row.state !== 'completed' || !row.parent || !command) continue;
    const target = command.match(/\borchestration send\s+--to(?:=|\s+)['"]*dispatch:(ctx_[a-z0-9]+)(?=['"\s]|$)/i)?.[1];
    if (!target) continue;
    const follow = receipt?.match(
      /^delivery=(?:follow_up|reopened) followUpOf=(ctx_[a-z0-9]+) dispatchId=(ctx_[a-z0-9]+)\s/i,
    );
    const message = receipt?.match(/^messageId=(msg_[a-z0-9]+)\s*$/i)?.[1];
    if (follow?.[1] === target || message)
      candidates.push({ row, target, dispatch: message ? target : follow[2], message });
  }
  if (!candidates.length) return;
  const ids = new Set(candidates.map((c) => "'" + c.dispatch + "'"));
  const messages = candidates.filter((c) => c.message).map((c) => "'" + c.message + "'");
  const sql = `SELECT d.id,d.assignee_handle as address,d.assignee_orca_session_id as child,
    d.follow_up_of_dispatch_id as previous,strftime('%s',d.created_at)*1000 as created,
    m.id as message,strftime('%s',m.created_at)*1000 as sent
    FROM dispatch_contexts d LEFT JOIN messages m ON m.to_handle='dispatch:'||d.id
    AND m.from_handle='orca_session_id:${session}' AND m.id IN (${messages.join(',') || 'NULL'})
    WHERE d.creator_orca_session_id='${session}' AND d.id IN (${[...ids].join(',')})`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
    timeout: 8000,
    maxBuffer: 8e6,
  });
  const records = JSON.parse(stdout || '[]');
  const turns = new Map(rows.filter((r) => r.kind === 'turn').map((r) => [r.id, r]));
  for (const { row, target, dispatch, message } of candidates) {
    const turn = turns.get(row.parent);
    const record = records.find((r) => r.id === dispatch && (message ? r.message === message : r.previous === target));
    if (!turn || !record?.address || !record.child) continue;
    const at = message ? record.sent : record.created;
    // SQLite stores creation times to whole seconds.
    if (
      !Number.isFinite(at) ||
      !Number.isFinite(turn.started) ||
      !Number.isFinite(row.observed) ||
      at + 999 < Math.max(turn.started, row.observed) ||
      at > (turn.ended ?? Date.now())
    )
      continue;
    row.followUp = { dispatch, worker: { address: record.address, orcaSessionId: record.child } };
  }
}

// Status mail has no payload. Use the host's provenance, never a dispatch ID
// found in the subject, body or a worker-supplied status payload.
export async function correlateMail(rows, session, db) {
  if (!/^[a-f0-9-]{36}$/i.test(session)) throw Error('无效会话');
  const notices = rows.filter(
    (r) =>
      r.role === 'user' &&
      r.origin?.kind === 'agent' &&
      r.origin.orchestration?.message === 'mail-notice' &&
      Array.isArray(r.origin.orchestration.messages),
  );
  const ids = [
    ...new Set(
      notices
        .flatMap((row) => row.origin.orchestration.messages.map((m) => m?.messageId))
        .filter((id) => typeof id === 'string' && /^msg_[a-z0-9_-]{1,128}$/i.test(id)),
    ),
  ];
  const records = new Map();
  for (let i = 0; i < ids.length; i += 250) {
    const keys = ids
      .slice(i, i + 250)
      .map((id) => "'" + id + "'")
      .join(',');
    const sql = `SELECT m.id,m.type,m.run_id as run,m.from_handle as sender,d.assignee_handle as address,m.to_handle as mailbox,
      d.id as dispatch,d.assignee_orca_session_id as child
      FROM messages m JOIN message_dispatch_provenance p ON p.message_id=m.id
      JOIN dispatch_contexts d ON d.id=p.dispatch_id AND d.run_id=m.run_id
      WHERE m.id IN (${keys}) AND d.creator_orca_session_id='${session}'
      AND (m.from_handle=d.assignee_handle OR m.from_handle='dispatch:'||d.id) AND m.to_handle='run:'||d.run_id`;
    const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
      timeout: 8000,
      maxBuffer: 2e6,
    });
    for (const record of JSON.parse(stdout || '[]')) records.set(record.id, record);
  }
  for (const row of notices) {
    const { mailbox, messages } = row.origin.orchestration;
    row.mail = messages.map((message) => {
      const record = records.get(message?.messageId);
      if (
        !record?.child ||
        record.run !== message.runId ||
        record.sender !== message.from ||
        record.mailbox !== mailbox
      )
        return null;
      return record;
    });
  }
}

// A missing list entry alone also occurs during startup and account changes.
export async function deletedChat(
  id,
  db = join(homedir(), 'Library/Application Support/orca/agent-session-domain.db'),
) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw Error('无效会话');
  const sql = `SELECT EXISTS (
    SELECT 1 FROM agent_session_store_meta
    WHERE key='chat.deleted:${id}' AND json_extract(value,'$.chatId')='${id}'
      AND json_type(value,'$.sessionIds')='array'
      AND EXISTS (SELECT 1 FROM json_each(agent_session_store_meta.value,'$.sessionIds') WHERE value='${id}')
      AND NOT EXISTS (SELECT 1 FROM agent_session_records WHERE session_id='${id}')
  )`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-cmd', '.timeout 2000', db, sql], { timeout: 4000 });
  return stdout.trim() === '1';
}
