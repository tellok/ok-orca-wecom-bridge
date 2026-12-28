import { cli, hash } from './session.mjs';
import { preferences } from './notifications.mjs';
import { scheduleRule } from './policy.mjs';

const begin = '【Orca WeCom Bridge 托管说明 ';
const end = '【Orca WeCom Bridge 托管结束】';
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
function policyPrompt(task, flags) {
  const { prompt, id, bot } = task;
  if (typeof prompt !== 'string' || task.promptTruncated || !prompt.trim()) throw Error();
  const owner = hash(bot.botId, id).slice(0, 20);
  const base = prompt.split(begin);
  let original = prompt;
  if (base.length !== 1 || prompt.includes(end)) {
    if (base.length !== 2 || prompt.split(end).length !== 2 || !base[0].endsWith('\n\n')) throw Error();
    const marker = base[1].match(/^([a-f0-9]{20}) ([a-f0-9]{64})】\n/);
    if (!marker || marker[1] !== owner) throw Error();
    const block = base[1].slice(marker[0].length).split('\n' + end);
    if (block.length !== 2 || hash(block[0]) !== marker[2]) throw Error();
    original = base[0].slice(0, -2) + block[1];
  }
  if (!flags?.enabled) return original;
  const body = scheduleRule(preferences(flags));
  return original + '\n\n' + begin + owner + ' ' + hash(body) + '】\n' + body + '\n' + end;
}

export function synchronizer({ bot, router, log, alive, call = cli }) {
  let tail = Promise.resolve(),
    pending = false,
    failed = false;
  async function scan(remove) {
    const { automations } = await call('automations', 'list');
    const tasks = automations.filter((t) => t.bot?.botId === bot.id && idPattern.test(t.id));
    if (!tasks.length) return;
    const { chats } = await call('bot', 'chats', '--bot', bot.id, '--all');
    if (!Array.isArray(chats) || !chats.length) throw Error();
    const targets = async () =>
      new Map(
        (await router.bindings())
          .filter((r) => chats.some((c) => c.id === r.id && !c.home && !c.closed))
          .map((r) => [r.id, r.flags]),
      );
    const rooms = await targets();
    function plan(t, map) {
      const id = t.bot.chat?.sessionId;
      const flags = !remove && t.bot.runsIn === 'chat' && t.rrule && t.rrule !== 'none' && map.get(id);
      if (!flags && !t.prompt?.includes(begin)) return t.prompt;
      return policyPrompt(t, flags);
    }
    let errors = 0;
    for (const t of tasks) {
      if (!alive()) return;
      const fields = { trace: t.id };
      try {
        const next = plan(t, rooms);
        if (next === t.prompt) continue;
        const show = async () => (await call('automations', 'show', t.id)).automation;
        const current = await show();
        if (
          current.id !== t.id ||
          current.bot?.botId !== bot.id ||
          current.prompt !== t.prompt ||
          current.updatedAt !== t.updatedAt ||
          current.bot.chat?.sessionId !== t.bot.chat?.sessionId ||
          plan(current, await targets()) !== next
        ) {
          log('warn', 'schedule.changed', fields);
          errors++;
          continue;
        }
        if (!alive()) return;
        await call('automations', 'edit', t.id, '--prompt', next);
        const after = await show();
        if (after.prompt !== next || after.bot?.botId !== bot.id || after.bot.chat?.sessionId !== t.bot.chat?.sessionId)
          throw Error();
        log('info', next.includes(begin) ? 'schedule.synced' : 'schedule.removed', fields);
      } catch {
        errors++;
        log('warn', 'schedule.conflict_or_failed', fields);
      }
    }
    log('debug', 'schedule.checked', { rows: tasks.length, outputs: errors });
    return errors === 0;
  }
  function sync(remove = false) {
    if (pending && !remove) return tail;
    pending = true;
    tail = tail.then(async () => {
      pending = false;
      if (!alive()) return false;
      try {
        failed = !((await scan(remove)) ?? true);
      } catch {
        failed = true;
        log('warn', 'schedule.scan_failed');
      }
      return !failed;
    });
    return tail;
  }
  return { sync, warning: () => (failed ? '部分定时任务说明未同步，请检查权限、托管段或任务变更。' : '') };
}
