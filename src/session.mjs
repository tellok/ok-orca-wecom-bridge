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
  ).catch((error) => {
    if (args[0] === 'agent' && args[1] === 'wait' && error.code === 2 && error.stdout) return error;
    throw error;
  });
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
export const groupTitle = (name, target) => '企业微信-' + name + '-' + target.slice(-6);

function legacyName(title, target) {
  const suffix = '-' + target.slice(0, 8);
  if (title?.startsWith('企业微信-') && title.endsWith(suffix)) return title.slice('企业微信-'.length, -suffix.length);
}

export function migratedRoom(r) {
  if (!r.group || !r.id || !r.target) return;
  const name = legacyName(r.title, r.target);
  if (!name) return;
  const title = groupTitle(r.alias || name, r.target);
  if (title !== r.title) return { ...r, title };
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
    title: group ? groupTitle(name, target) : '企业微信-' + name + '-' + target.slice(0, 8),
  };
}
export class MissingChat extends Error {}
export async function launchRoom(bot, call = cli) {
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
  return outcome.sessionId;
}
export async function ensureRoom(bot, r, call = cli, previousTitle) {
  if (!r.id) r.id = await launchRoom(bot, call);
  const { chats } = await call('bot', 'chats', '--bot', bot.id, '--all');
  if (
    Array.isArray(chats) &&
    chats.length > 0 &&
    chats.every((c) => typeof c?.id === 'string' && c.id && c.id !== r.id)
  )
    throw new MissingChat('原会话不在列表中');
  const chat = chats.find((c) => c.id === r.id && !c.home && !c.closed);
  if (!chat) throw Error('原会话不可用，请恢复会话');
  // Preserve names edited directly in Orca between plugin runs.
  if (previousTitle && chat.title && chat.title !== previousTitle && chat.title !== r.title) {
    r.alias = legacyName(chat.title, r.target) || chat.title;
    r.title = groupTitle(r.alias, r.target);
  }
  if (chat.title === r.title) r.named = r.title;
  if (r.named !== r.title) {
    await call('chat', 'rename', '--session', r.id, '--name', r.title);
    r.named = r.title;
  }
  return r.id;
}
export const sendNow = (id, text, call = cli) => call('agent', 'send', id, '--text', text, '--now');
// Orca mail notices carry payload offsets into the user message. Never search
// arbitrary prose for a dispatch ID or treat worker text as a bridge prompt.
function workerNotices(row, pending) {
  const { senders, orchestration } = row.origin;
  if (
    orchestration?.message !== 'mail-notice' ||
    !Array.isArray(senders) ||
    !Array.isArray(orchestration.messages) ||
    !orchestration.messages.length
  )
    return [];
  const matches = [];
  for (const [index, message] of orchestration.messages.entries()) {
    if (!message) return [];
    const record = row.mail?.[index];
    // A numbered notice must agree with the independent host lookup.
    if (message.messageId && (!record || record.id !== message.messageId)) return [];
    const terminal = !record || record.type === 'worker_done';
    let task, outcome;
    if (terminal) {
      const span = message.content?.payload;
      if (
        !Array.isArray(span) ||
        span.length !== 2 ||
        !span.every(Number.isSafeInteger) ||
        span[0] < 0 ||
        span[1] <= span[0] ||
        span[1] > row.text.length
      )
        return [];
      let payload;
      try {
        payload = JSON.parse(row.text.slice(...span));
      } catch {
        return [];
      }
      if (!['succeeded', 'failed', 'cancelled', 'interrupted'].includes(payload?.outcome)) return [];
      if (record && record.dispatch !== payload.dispatchId) return [];
      outcome = payload.outcome;
      task = pending.get(payload.dispatchId);
    } else {
      task = pending.get(record.dispatch);
    }
    if (!task || (record && (record.child !== task.worker.orcaSessionId || record.address !== task.worker.address)))
      return [];
    // Questions may be sent as dispatch:<id> with no relation flag. Only
    // accept that alias after the host proves its provenance and worker.
    const alias = record && message.from === record.sender && message.from === 'dispatch:' + record.dispatch;
    if (
      (!alias && message.from !== task.worker.address) ||
      !senders.some(
        (s) =>
          (s?.relation === 'worker' || (alias && s?.relation == null)) &&
          s?.party?.address === message.from &&
          s.party.orcaSessionId === task.worker.orcaSessionId,
      )
    )
      return [];
    matches.push({ task, terminal, outcome });
  }
  return matches;
}

export function outputs(rows, tokens, scheduledOpeners = []) {
  const prompts = new Map(scheduledOpeners),
    turns = new Map(),
    pending = new Map(),
    replies = new Map(),
    result = [],
    tails = new Map();
  // A --now message can be a child of an existing turn, without its own opener.
  // Keep turn membership separate from the segment that owns each new dispatch.
  const segments = new Map(),
    authors = new Map(),
    inline = new Set();
  const openers = new Set(rows.filter((r) => r.kind === 'turn').map((r) => r.opener));
  let current;
  for (const [index, row] of rows.entries()) {
    if (row.parent) tails.set(row.parent, row.ordinal);
    if (row.role === 'user') {
      if (row.origin?.kind === 'agent') {
        const tasks = workerNotices(row, pending);
        if (tasks.length) replies.set(row.id, tasks);
      } else {
        const token = tokens.find((t) => row.text.startsWith('[wecom:' + t + ']'));
        if (!token && row.parent && turns.has(row.parent) && !openers.has(row.id))
          turns.get(row.parent).privateInput = true;
        if (token) {
          prompts.set(row.id, token);
          // Older records may omit the parent. Require an adjacent reply
          // from this direct turn and exclude inputs opening their own turn.
          const next = rows[index + 1];
          const adjacent = !row.parent && current && next?.role === 'assistant' && next.parent === current.id;
          const parent = adjacent ? current : turns.get(row.parent);
          if (parent && !parent.continuation && !openers.has(row.id) && !parent.owners.has(token)) {
            parent.owners.add(token);
            inline.add(token);
            segments.set(parent.id, { token, owners: new Set([token]) });
          }
        }
      }
    }
    if (row.kind === 'turn') {
      current = undefined;
      const tasks = replies.get(row.opener);
      const token = prompts.get(row.opener) ?? tasks?.[0].task.token;
      if (!token) continue;
      const owners = tasks ? new Set(tasks.flatMap(({ task }) => [...task.tokens])) : new Set([token]);
      current = {
        ...row,
        token,
        owners,
        dispatches: [...new Set((tasks || []).map((m) => m.task.dispatch))],
        spawned: new Set(),
        workerFailed: tasks?.some((m) => m.terminal && m.outcome !== 'succeeded'),
        continuation: !!tasks,
        progress: tasks?.some((m) => !m.terminal),
      };
      turns.set(row.id, current);
      segments.set(row.id, { token, owners: new Set(owners) });
      // A notice may arrive before its turn. Keep waiting until the turn exists.
      for (const { task, terminal } of tasks || []) {
        if (terminal) pending.delete(task.dispatch);
        else for (const owner of owners) task.tokens.add(owner);
      }
    }
    if (row.role === 'assistant') authors.set(row, segments.get(row.parent)?.token);
    if (row.kind === 'tool-call' && row.followUp) {
      const owner = turns.get(row.parent);
      if (!owner || owner.privateInput) continue;
      const segment = segments.get(owner.id);
      const { dispatch, worker } = row.followUp;
      owner.spawned.add(dispatch);
      const task = pending.get(dispatch);
      if (!task) pending.set(dispatch, { dispatch, worker, token: segment.token, tokens: new Set(segment.owners) });
      else if (task.worker.address === worker.address && task.worker.orcaSessionId === worker.orcaSessionId)
        for (const token of segment.owners) task.tokens.add(token);
    }
    if (row.kind === 'agent-start') {
      // Thread-scoped starts lack a parent. Require both ordering and a time match.
      const owner = row.parent ? turns.get(row.parent) : current;
      if (!owner || owner.privateInput || !row.dispatch || !row.worker?.address || !row.worker.orcaSessionId) continue;
      if (
        !row.parent &&
        !(
          Number.isFinite(row.observed) &&
          Number.isFinite(owner.started) &&
          row.observed >= owner.started &&
          (owner.ended == null ? owner.state === 'running' : row.observed <= owner.ended)
        )
      )
        continue;
      owner.spawned.add(row.dispatch);
      if (!pending.has(row.dispatch))
        pending.set(row.dispatch, {
          dispatch: row.dispatch,
          worker: row.worker,
          token: segments.get(owner.id).token,
          tokens: new Set(segments.get(owner.id).owners),
        });
    }
  }
  for (const row of rows) {
    const turn = turns.get(row.parent);
    if (!turn || turn.privateInput || row.role !== 'assistant' || row.kind !== 'message' || !row.text.trim()) continue;
    if (row.text.trim() === 'Viewed image') continue;
    // A later item seals earlier prose. Never publish an in-progress tail.
    if (turn.state === 'completed' || tails.get(turn.id) > row.ordinal)
      result.push({ ...row, token: authors.get(row) ?? turn.token });
  }
  return {
    result,
    inline,
    turns: [...turns.values()],
    waiting: new Set([...pending.values()].flatMap((t) => [...t.tokens])),
  };
}
