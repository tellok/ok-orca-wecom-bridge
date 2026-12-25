import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { journal } from './journal.mjs';
import { hash, outputs } from './session.mjs';

const run = promisify(execFile);
const db = join(homedir(), 'Library/Application Support/orca/agent-session-domain.db');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const defaults = { enabled: false, start: true, progress: true, final: true, unchanged: true };
export function preferences(input) {
  const result = {};
  for (const key of Object.keys(defaults)) {
    if (typeof input?.[key] !== 'boolean') throw Error('无效通知设置');
    result[key] = input[key];
  }
  return result;
}
async function query(path, sql) {
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', path, sql], {
    timeout: 5000,
    maxBuffer: 4e6,
  });
  return JSON.parse(stdout || '[]');
}
const visible = 'root=1 AND hidden=0 AND subagent_row=0';
export async function scheduled(id, state, path = db) {
  if (!uuid.test(id) || !Number.isSafeInteger(state.cursor) || !Number.isSafeInteger(state.since))
    throw Error('无效会话');
  return query(
    path,
    `SELECT ordinal,item_id AS opener,json_extract(payload_json,'$.body.automationRun.runId') AS run,
 json_extract(payload_json,'$.body.automationRun.automation.id') AS automation,
 json_extract(payload_json,'$.body.automationRun.automation.name') AS name
 FROM journal_items WHERE session_id='${id}' AND ordinal>${state.cursor} AND ${visible}
 AND kind='message' AND message_role='user' AND json_type(payload_json,'$.observedAt')='integer' AND json_extract(payload_json,'$.observedAt')>=${state.since}
 AND json_extract(payload_json,'$.body.origin')='automation-run'
 AND json_extract(payload_json,'$.body.automationRun.trigger')='scheduled'
 ORDER BY ordinal LIMIT 50`,
  );
}

// Only Orca can associate a tool result with a root chat. The stdio process
// never chooses a recipient. Match its random receipt AND the recorded arguments.
export function fingerprint(kind, input) {
  if (!['text', 'progress', 'file', 'image'].includes(kind)) throw Error('无效类型');
  const field = ['text', 'progress'].includes(kind) ? 'text' : 'name';
  const value = input?.[field];
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > (field === 'text' ? 12000 : 180) ||
    (field === 'name' && !/^[^./\\\x00-\x1f][^/\\\x00-\x1f]*$/.test(value))
  )
    throw Error('无效通知');
  return hash(kind === 'progress' ? 'text' : kind, field === 'text' ? value.trim() : value);
}
export async function proof(p, ids, path = db) {
  if (!uuid.test(p.id) || !Number.isSafeInteger(p.time) || !ids.length || !ids.every((id) => uuid.test(id))) return;
  const rows = await query(
    path,
    `SELECT session_id AS session,turn_item_id AS parent,
 (SELECT u.item_id FROM journal_items u JOIN journal_items t
 ON t.session_id=u.session_id AND t.item_id=u.turn_item_id AND t.kind='turn'
 WHERE u.session_id=c.session_id AND u.turn_item_id=c.turn_item_id AND u.kind='message'
 AND u.message_role='user' AND u.root=1 AND u.hidden=0 AND u.subagent_row=0
 AND u.ordinal>t.ordinal AND u.ordinal<c.ordinal ORDER BY u.ordinal DESC LIMIT 1) AS segment,
 json_extract(payload_json,'$.body.mcpIdentity.tool') AS tool,
 json_extract(payload_json,'$.body.input') AS args,
 json_extract(payload_json,'$.body.output.head') AS receipt
 FROM journal_items c WHERE session_id IN (${ids.map((id) => "'" + id + "'").join(',')}) AND ${visible}
 AND kind='tool-call' AND lifecycle_state='completed' AND turn_item_id IS NOT NULL
 AND json_extract(payload_json,'$.body.mcpIdentity.server')='wecom-bridge'
 AND json_extract(payload_json,'$.observedAt') BETWEEN ${p.time - 120000} AND ${p.time + 120000}
 AND instr(json_extract(payload_json,'$.body.output.head'),'${p.id}')>0 LIMIT 2`,
  );
  if (rows.length !== 1) return;
  const row = rows[0],
    receipt = JSON.parse(row.receipt),
    args = JSON.parse(row.args);
  if (
    receipt.id !== p.id ||
    receipt.status !== 'pending' ||
    row.tool !== 'wecom_send_' + p.kind ||
    Object.keys(args).length !== 1 ||
    fingerprint(p.kind, args) !== p.digest
  )
    return;
  return { session: row.session, parent: row.parent, inline: row.segment, ...args };
}

export const notificationId = (id, parent, digest) => hash('notify', id, parent, digest);
export async function collect(room, discover = scheduled, read = journal) {
  const state = room.automation;
  const flags = state.flags;
  const events = [];
  for (const item of await discover(room.id, state)) {
    state.cursor = Math.max(state.cursor, item.ordinal);
    if (
      !uuid.test(item.run) ||
      !uuid.test(item.automation) ||
      !item.opener ||
      state.runs.some((x) => x.run === item.run) ||
      state.finished.includes(item.run)
    )
      continue;
    const task = {
      ...item,
      name: String(item.name || '定时任务')
        .replace(/[\r\n]/g, ' ')
        .slice(0, 70),
      seen: [],
    };
    state.runs.push(task);
    if (flags.start) events.push({ id: hash(item.run, 'start'), text: '⏱ ' + task.name + ' 已开始。', phase: 'start' });
  }
  if (!state.runs.length) return events;
  const rows = await read(room.id, Math.min(...state.runs.map((x) => x.ordinal)));
  const privateTurns = new Set(
    rows.filter((x) => x.parent && x.role === 'user' && x.origin?.kind !== 'agent').map((x) => x.parent),
  );
  for (const task of [...state.runs]) {
    const { turns, result, waiting } = outputs(rows, new Map([[task.opener, task.run]]));
    if (!turns.length) continue;
    // A manual insertion makes the remaining ownership ambiguous.
    if (turns.some((t) => privateTurns.has(t.id))) {
      task.blocked = true;
    }
    const complete =
      !waiting.size && turns.every((t) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(t.state));
    const last = turns.at(-1);
    const tail = rows.findLast((row) => row.parent === last.id);
    const silent = (text) => /^(?:NO_REPLY|无变化[。！]?|本轮无变化[。！]?)$/i.test(text.trim());
    if (!task.blocked) {
      for (const row of result) {
        if (!row.id || task.seen.includes(row.id)) continue;
        task.seen.push(row.id);
        if (silent(row.text)) continue;
        const phase = complete && row.id === tail?.id ? 'final' : 'progress';
        if (!flags[phase]) continue;
        const text = row.text.trim();
        if (/\[wecom:|\/Users\/|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+/i.test(text)) continue;
        events.push({
          id: notificationId(room.id, row.parent, hash('text', text)),
          text,
          phase,
        });
      }
      if (complete) {
        const failed = turns.some((t) => t.state !== 'completed' || t.workerFailed || t.outcome === 'failure');
        if (failed && flags.final)
          events.push({
            id: hash(task.run, 'failure'),
            text: task.name + ' 执行异常，请在 Orca 核查。',
            phase: 'failed',
          });
        else if (!failed && flags.unchanged && tail?.role === 'assistant' && silent(tail.text))
          events.push({
            id: hash(task.run, 'unchanged'),
            text: task.name + ' 已结束，本轮无更新。',
            phase: 'unchanged',
          });
      }
    }
    if (complete || task.blocked) {
      state.finished = [...state.finished.slice(-499), task.run];
      state.runs.splice(state.runs.indexOf(task), 1);
    }
  }
  return events;
}
