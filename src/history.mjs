import { cli } from './session.mjs';
import { journal } from './journal.mjs';

// The CLI has no turn IDs. Only trust a complete suffix with a single proven opener.
export async function history(id, after, jobs, call = cli, fallback = journal, report = () => {}) {
  let stage = jobs.length !== 1 ? 'multiple' : 'no_receipt';
  try {
    if (jobs.length !== 1 || !jobs[0].request) throw Error();
    const { token, request } = jobs[0];
    stage = 'wait';
    const receipt = await call('agent', 'wait', request, '--timeout', '1');
    stage = receipt?.turn === 'shared' ? 'shared' : 'receipt';
    if (
      !receipt ||
      receipt.requestId !== request ||
      receipt.orcaSessionId !== id ||
      receipt.turn === 'shared' ||
      !['done', 'timed_out'].includes(receipt.status)
    )
      throw Error();
    stage = 'read';
    const data = await call('agent', 'read', id, '--limit', '100');
    if (data.orcaSessionId !== id) throw Error();
    stage = 'entries';
    const start = data.entries.findIndex((e) => e.role === 'user' && e.text?.startsWith('[wecom:' + token + ']'));
    const entries = data.entries.slice(start + 1);
    if (
      start < 0 ||
      entries.some(
        (e) =>
          e.kind !== 'tool' &&
          (e.role !== 'assistant' || e.shortened || e.kind !== 'message' || typeof e.text !== 'string' || e.subagent),
      )
    )
      throw Error();
    const done =
      receipt?.status === 'done' && receipt.outcome === 'success' && receipt.turn === 'own' && data.state === 'done';
    if (!done && data.state !== 'working') throw Error();
    if (done && entries.at(-1)?.role !== 'assistant') throw Error();
    report(done ? 'history.cli_done' : 'history.cli_working');
    return [
      { kind: 'message', role: 'user', id: 'input', text: data.entries[start].text, ordinal: 1 },
      { kind: 'turn', synthetic: true, id: token, opener: 'input', state: done ? 'completed' : 'running', ordinal: 2 },
      ...entries.map((e, i) => ({ ...e, id: 'cli-' + i, parent: token, ordinal: i + 3 })),
    ];
  } catch {
    report('history.fallback.' + stage);
    return fallback(id, after);
  }
}

// agent read omits thread-level agent-start entries even for a successful own turn.
// Confirm closure against the journal before releasing a job and its pinned attachments.
export async function deliveryHistory(id, after, jobs, call = cli, fallback = journal, report = () => {}) {
  if (jobs.some((job) => job.delegated)) return fallback(id, after);
  const rows = await history(id, after, jobs, call, fallback, report);
  if (!rows.some((row) => row.synthetic && row.state === 'completed')) return rows;
  report('history.verify_delegation');
  return fallback(id, after);
}
