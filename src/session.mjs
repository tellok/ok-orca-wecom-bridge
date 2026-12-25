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
