import { hash } from './session.mjs';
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
export function validate(kind, input) {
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

  return { [field]: field === 'text' ? value.trim() : value };
}

// The MCP process cannot know the Orca call ID. Only accept a completed
// host record from this integration with a matching local handoff.
export function explicit(row, since) {
  if (row.kind !== 'tool-call' || !row.parent || !row.tool?.startsWith('wecom_send_') || row.state !== 'completed')
    return;
  if (typeof row.callId !== 'string' || !row.callId.trim()) throw Error('缺少调用标识');
  const kind = row.tool.slice('wecom_send_'.length);
  const args = JSON.parse(row.args),
    receipt = JSON.parse(row.receipt);
  if (
    !args ||
    Object.keys(args).length !== 1 ||
    receipt?.status !== 'pending' ||
    !Number.isSafeInteger(receipt.acceptedAt) ||
    receipt.acceptedAt < since ||
    Math.abs(row.observed - receipt.acceptedAt) > 120000
  )
    throw Error('无法核验调用');
  return {
    kind,
    ...validate(kind, args),
    deadline: receipt.acceptedAt,
    callId: row.callId,
    parent: row.parent,
    ordinal: row.ordinal,
    phase: 'explicit',
  };
}

export function messages(room, rows, log = () => {}) {
  const inputs = new Set(room.inputs),
    events = [],
    sources = new Map(),
    tails = new Map(),
    inline = new Map(),
    privateTurns = new Set();
  const flags = room.automation?.flags;
  const turns = new Map(rows.filter((r) => r.kind === 'turn').map((r) => [r.id, r]));
  const openers = new Set([...turns.values()].map((t) => t.opener));
  let current;
  for (const row of rows) {
    if (row.kind === 'turn') current = row.id;
    if (row.parent) tails.set(row.parent, row);
    if (row.role !== 'user' || row.kind !== 'message') continue;
    if (inputs.has(row.id)) {
      sources.set(row.id, { group: true });
      // A verified --now input is a boundary only inside an authorized schedule.
      // Never promote a manual/unknown turn, or retroactively publish earlier text.
      if (room.group && row.parent && !openers.has(row.id)) {
        const parent = turns.get(row.parent);
        if (parent && parent.ordinal < row.ordinal && sources.get(parent.opener)?.run) {
          if (!inline.has(parent.id)) inline.set(parent.id, row.ordinal);
          log('debug', 'source.inline_group', { room: room.key, trace: row.id, item: row.ordinal });
        }
      }
      continue;
    }
    if (!openers.has(row.id) && (row.parent || current)) privateTurns.add(row.parent || current);
    const run = row.schedule;
    if (
      !room.group ||
      !flags?.enabled ||
      row.origin !== 'automation-run' ||
      row.observed < room.automation.since ||
      run?.trigger !== 'scheduled' ||
      !uuid.test(run.runId) ||
      !uuid.test(run.automation?.id)
    )
      continue;
    const name = String(run.automation.name || '定时任务')
      .replace(/[\r\n]/g, ' ')
      .slice(0, 70);
    sources.set(row.id, { name, run: run.runId });
    if (flags.start)
      events.push({
        ordinal: row.ordinal,
        id: hash(run.runId, 'start'),
        phase: 'start',
        text: '⏱ ' + name + ' 已开始。',
      });
  }
  // Only suppress a plain echo of a tool message. Never coalesce two calls.
  const echoes = new Set();
  for (const row of rows) {
    if (!room.group || !row.tool) continue;
    try {
      const event = explicit(row, room.since);
      if (event) {
        events.push(event);
        if (event.text) echoes.add(hash(event.parent, event.text));
      }
    } catch {
      log('warn', 'call.rejected', { room: room.key, trace: row.callId });
    }
  }
  for (const row of rows) {
    const turn = turns.get(row.parent),
      source = sources.get(turn?.opener);
    if (row.kind !== 'message' || row.role !== 'assistant' || !row.id) continue;
    if (!source || privateTurns.has(row.parent)) {
      log('debug', source ? 'source.private' : 'source.unverified', {
        room: room.key,
        trace: row.id,
        item: row.ordinal,
      });
      continue;
    }
    const final = tails.get(row.parent) === row;
    if (final && turn.state !== 'completed') continue;
    const phase = final ? 'final' : 'progress';
    let text = row.text?.trim();
    if (!text || text === 'Viewed image' || echoes.has(hash(row.parent, text))) continue;
    if (!source.group) {
      if (/^(?:NO_REPLY|无变化[。！]?|本轮无变化[。！]?)$/i.test(text)) {
        if (final && flags.unchanged)
          events.push({
            ordinal: row.ordinal,
            id: hash(source.run, 'unchanged'),
            phase: 'unchanged',
            text: source.name + ' 已结束，本轮无更新。',
          });
        continue;
      }
      const groupReply = row.ordinal > (inline.get(row.parent) ?? Infinity);
      if (!groupReply && !flags[phase]) continue;
      if (/\[wecom:|\/Users\/|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+/i.test(text)) {
        log('debug', 'source.filtered', { room: room.key, trace: row.id, item: row.ordinal });
        continue;
      }
      if (groupReply) log('debug', 'source.group_reply', { room: room.key, trace: row.id, item: row.ordinal });
    }
    events.push({ ordinal: row.ordinal, id: hash('message', row.id), phase, text });
  }
  for (const t of turns.values()) {
    const source = sources.get(t.opener);
    if (
      source?.run &&
      flags.final &&
      !privateTurns.has(t.id) &&
      ['failed', 'interrupted', 'cancelled'].includes(t.state)
    )
      events.push({
        ordinal: tails.get(t.id)?.ordinal ?? t.ordinal,
        id: hash(source.run, 'failure'),
        phase: 'failed',
        text: source.name + ' 执行异常，请在 Orca 核查。',
      });
  }
  return events.sort((a, b) => a.ordinal - b.ordinal);
}
