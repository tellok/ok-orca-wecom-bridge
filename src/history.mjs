import { cli } from './session.mjs';
import { journal } from './journal.mjs';

// The CLI has no turn IDs. Only trust a complete suffix with a single proven opener.
export async function history(id, after, jobs, call = cli, fallback = journal) {
  try {
    if (jobs.length !== 1 || !jobs[0].request) throw Error();
    const { token, request } = jobs[0];
    const receipt = await call('agent', 'wait', request, '--timeout', '1');
    if (
      !receipt ||
      receipt.requestId !== request ||
      receipt.orcaSessionId !== id ||
      receipt.turn === 'shared' ||
      !['done', 'timed_out'].includes(receipt.status)
    )
      throw Error();
    const data = await call('agent', 'read', id, '--limit', '100');
    if (data.orcaSessionId !== id) throw Error();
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
    return [
      { kind: 'message', role: 'user', id: 'input', text: data.entries[start].text, ordinal: 1 },
      { kind: 'turn', id: token, opener: 'input', state: done ? 'completed' : 'running', ordinal: 2 },
      ...entries.map((e, i) => ({ ...e, id: 'cli-' + i, parent: token, ordinal: i + 3 })),
    ];
  } catch {
    return fallback(id, after);
  }
}
