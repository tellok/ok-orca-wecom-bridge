export const defaults = { enabled: true, start: true, progress: true, final: true, unchanged: true };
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
  const events = [];
  for (const row of rows) {
    if (!row.tool) continue;
    try {
      const event = explicit(row, room.since);
      if (event) events.push(event);
    } catch {
      log('warn', 'call.rejected', { room: room.key, trace: row.callId });
    }
  }
  return events;
}
