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
  // Do not project chat text, user prompts, schedules or worker output.
  const sql = `SELECT ordinal,kind,turn_item_id AS parent,lifecycle_state AS state,
    coalesce((SELECT u.item_id FROM journal_items u
      WHERE u.session_id=c.session_id AND u.turn_item_id=c.turn_item_id
      AND u.ordinal<c.ordinal AND u.kind='message' AND u.message_role='user'
      AND u.root=1 AND u.hidden=0 AND u.subagent_row=0 ORDER BY u.ordinal DESC LIMIT 1),
      (SELECT t.opener_item_id FROM journal_items t WHERE t.session_id=c.session_id
      AND t.item_id=c.turn_item_id AND t.kind='turn')) AS source,
    json_extract(payload_json,'$.observedAt') AS observed,
    json_extract(payload_json,'$.body.mcpIdentity.tool') AS tool,
    json_extract(payload_json,'$.body.callId') AS callId,
    json_extract(payload_json,'$.body.input') AS args,
    json_extract(payload_json,'$.body.output.head') AS receipt
    FROM journal_items c WHERE session_id='${id}' AND ordinal>${cursor}
    AND root=1 AND hidden=0 AND subagent_row=0 AND kind='tool-call'
    AND json_type(payload_json,'$.observedAt')='integer' AND json_extract(payload_json,'$.observedAt')>=${since}
    AND json_extract(payload_json,'$.body.mcpIdentity.server')='wecom-bridge'
    AND json_extract(payload_json,'$.body.mcpIdentity.tool') IN ('wecom_send_text','wecom_send_progress','wecom_send_image','wecom_send_file')
    ORDER BY ordinal`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
    maxBuffer: 32e6,
    timeout: 8000,
  });
  return JSON.parse(stdout || '[]');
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
