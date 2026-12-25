import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);

// Project only root chat events. Do not read worker mail or orchestration data.
export async function journal(
  id,
  since,
  cursor = 0,
  db = join(homedir(), 'Library/Application Support/orca/agent-session-domain.db'),
) {
  if (!/^[a-f0-9-]{36}$/i.test(id) || !Number.isSafeInteger(since) || !Number.isSafeInteger(cursor))
    throw Error('无效会话');
  // Include earlier context for new records, including inline private input.
  const sql = `WITH recent AS (
   SELECT ordinal,item_id,turn_item_id,opener_item_id FROM journal_items
   WHERE session_id='${id}' AND ordinal>${cursor} AND root=1 AND hidden=0 AND subagent_row=0
   AND json_extract(payload_json,'$.observedAt')>=${since}
  ), boundary AS (
   SELECT min(coalesce(o.ordinal,t.ordinal,n.ordinal)) AS first FROM recent n
   LEFT JOIN journal_items t ON t.session_id='${id}' AND t.item_id=n.turn_item_id AND t.kind='turn'
   LEFT JOIN journal_items o ON o.session_id='${id}' AND o.item_id=coalesce(n.opener_item_id,t.opener_item_id)
  )
  SELECT ordinal,item_id AS id,kind,message_role AS role,turn_item_id AS parent,
 opener_item_id AS opener,lifecycle_state AS state,
 json_extract(payload_json,'$.observedAt') AS observed,
 CASE WHEN message_role='user' THEN json_extract(payload_json,'$.body.origin') END AS origin,
 CASE WHEN message_role='user' THEN json_extract(payload_json,'$.body.automationRun') END AS schedule,
 CASE WHEN message_role='assistant' THEN json_extract(payload_json,'$.body.blocks') END AS blocks,
 CASE WHEN kind='tool-call' AND json_extract(payload_json,'$.body.mcpIdentity.server')='wecom-bridge'
 THEN json_extract(payload_json,'$.body.mcpIdentity.tool') END AS tool,
 CASE WHEN kind='tool-call' THEN json_extract(payload_json,'$.body.callId') END AS callId,
 CASE WHEN kind='tool-call' AND json_extract(payload_json,'$.body.mcpIdentity.server')='wecom-bridge'
 THEN json_extract(payload_json,'$.body.input') END AS args,
 CASE WHEN kind='tool-call' AND json_extract(payload_json,'$.body.mcpIdentity.server')='wecom-bridge'
 THEN json_extract(payload_json,'$.body.output.head') END AS receipt
 FROM journal_items WHERE session_id='${id}' AND root=1 AND hidden=0 AND subagent_row=0
 AND ordinal>=(SELECT first FROM boundary) AND kind IN ('message','turn','tool-call','tool')
 AND json_type(payload_json,'$.observedAt')='integer' AND json_extract(payload_json,'$.observedAt')>=${since}
 ORDER BY ordinal`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
    maxBuffer: 32e6,
    timeout: 8000,
  });
  return JSON.parse(stdout || '[]').map((row) => ({
    ...row,
    schedule: JSON.parse(row.schedule || 'null'),
    text: JSON.parse(row.blocks || '[]')
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(''),
  }));
}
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
