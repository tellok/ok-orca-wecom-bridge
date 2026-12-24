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
    CASE WHEN kind='agent-start' THEN json_extract(payload_json,'$.observedAt') END as observed,
    CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.startedAt') END as started,
    CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.completedAt') END as ended
    FROM journal_items WHERE session_id='${id}' AND ordinal>=${after} AND root=1 AND hidden=0 AND subagent_row=0
    AND (kind IN ('turn','tool-call','tool','agent-start') OR (kind='message' AND message_role IN ('assistant','user')))
    ORDER BY ordinal`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
    maxBuffer: 32e6,
    timeout: 8000,
  });
  return JSON.parse(stdout || '[]').map((row) => ({
    ...row,
    origin: JSON.parse(row.origin || 'null'),
    worker: JSON.parse(row.worker || 'null'),
    text: (JSON.parse(row.blocks || '[]') || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(''),
  }));
}
