import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const run = promisify(execFile);
export const hash = (...args) => createHash('sha256').update(JSON.stringify(args)).digest('hex');
export async function cli(...args) {
  const { stdout } = await run(
    process.env.ORCA_CLI_COMMAND || '/Applications/Orca.app/Contents/Resources/bin/orca',
    [...args, '--environment', 'local', '--json'],
    { timeout: 30000, maxBuffer: 8e6 },
  );
  const data = JSON.parse(stdout);
  if (!data.ok) throw Error('Orca 调用失败');
  return data.result;
}
export async function resolveBot(name) {
  const bot = (await cli('bot', 'list')).bots.find((b) => b.id === name || b.name === name);
  if (!bot || bot.paused) throw Error('找不到可用的 Bot');
  const base = join(homedir(), '.orca/bots');
  for (const dir of await readdir(base)) {
    const path = join(base, dir);
    const data = await readFile(join(path, 'bot.json'), 'utf8').catch(() => null);
    if (data && JSON.parse(data).id === bot.id) {
      const { worktree } = await cli('worktree', 'show', '--worktree', 'path:' + path);
      return { id: bot.id, agent: bot.agent, workspace: worktree.id };
    }
  }
  throw Error('工作区不可用');
}
export function route(bot, account, b) {
  const group = b.chattype === 'group';
  const target = group ? b.chatid : b.from?.userid;
  if (!target || !b.from?.userid || !b.msgid || !['group', 'single'].includes(b.chattype)) throw Error('无效消息');
  const name = (group ? b.chatname || b.chat_name || '群聊' : b.from.name || '私聊')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 70);
  return {
    key: hash(bot.id, account, b.chattype, target),
    target,
    title: '企业微信-' + name + '-' + target.slice(0, 8),
  };
}
export async function ensureRoom(bot, r, call = cli) {
  if (!r.id) {
    const { outcome, worktreeId } = await call(
      'agent',
      'launch',
      '--agent',
      bot.agent,
      '--surface',
      'chat',
      '--worktree',
      bot.workspace,
    );
    if (worktreeId !== bot.workspace || outcome.kind !== 'structured' || !outcome.sessionId) throw Error('工作区错误');
    r.id = outcome.sessionId;
  }
  const { chats } = await call('bot', 'chats', '--bot', bot.id, '--all');
  if (!chats.some((c) => c.id === r.id && !c.home && !c.closed)) throw Error('原会话不可用，请恢复会话');
  if (r.named !== r.title) {
    await call('chat', 'rename', '--session', r.id, '--name', r.title);
    r.named = r.title;
  }
  return r.id;
}
export const sendNow = (id, text, call = cli) => call('agent', 'send', id, '--text', text, '--now');
export async function journal(id, after = 0) {
  if (!/^[a-f0-9-]{36}$/i.test(id) || !Number.isSafeInteger(after)) throw Error('无效会话');
  const db = join(homedir(), 'Library/Application Support/orca/agent-session-domain.db');
  const sql = `SELECT ordinal,item_id as id,kind,message_role as role,turn_item_id as parent,opener_item_id as opener,lifecycle_state as state,CASE WHEN kind='message' THEN json_extract(payload_json,'$.body.blocks') END as blocks FROM journal_items WHERE session_id='${id}' AND ordinal>=${after} AND root=1 AND hidden=0 AND subagent_row=0 AND (kind IN ('turn','tool-call','tool') OR (kind='message' AND message_role IN ('assistant','user'))) ORDER BY ordinal`;
  const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 2000', db, sql], {
    maxBuffer: 32e6,
    timeout: 8000,
  });
  return JSON.parse(stdout || '[]').map((row) => ({
    ...row,
    text: (JSON.parse(row.blocks || '[]') || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(''),
  }));
}
// Only forward turns opened by a persisted, random bridge prompt.
export function outputs(rows, tokens) {
  const prompts = new Map(),
    turns = new Map(),
    result = [],
    tails = new Map();
  for (const row of rows) {
    if (row.parent) tails.set(row.parent, row.ordinal);
    if (row.role === 'user') {
      const token = tokens.find((t) => row.text.startsWith('[wecom:' + t + ']'));
      if (token) prompts.set(row.id, token);
    }
    if (row.kind === 'turn' && prompts.has(row.opener)) turns.set(row.id, { ...row, token: prompts.get(row.opener) });
  }
  for (const row of rows) {
    const turn = turns.get(row.parent);
    if (!turn || row.role !== 'assistant' || row.kind !== 'message' || !row.text.trim()) continue;
    // A later item seals earlier prose. Never publish an in-progress tail.
    if (turn.state === 'completed' || tails.get(turn.id) > row.ordinal) result.push({ ...row, token: turn.token });
  }
  return { result, turns: [...turns.values()] };
}
