import { draw } from './openers.mjs';
import { explicit } from './notifications.mjs';

// The deadline must not wait behind media preparation, another input or a network ACK.
export function waiting({ storage, serial, post, read, connected, log, schedule }) {
  return function arm({ key, target }, mid, start, prefix) {
    const trace = { room: key, trace: mid };
    let cancelled = false,
      id,
      operation,
      admitted = false;
    const report = (level, event, extra = {}) => {
      log(level, 'wait.' + event, { ...trace, ms: Date.now() - start, ...extra });
    };
    const active = () => !cancelled && connected();
    async function fire() {
      if (!active()) return report('debug', 'inactive');
      const deckKey = 'ack-' + key;
      const item = await serial(deckKey, async () => {
        const previous = await storage.get(deckKey);
        const seen = previous?.attempts || [];
        if (seen.includes(mid)) return report('debug', 'duplicate');
        if (!admitted && (await storage.get(prefix + key))?.seen?.includes(mid)) return report('debug', 'duplicate');
        if (operation) {
          // Recheck even if the regular poll has already advanced its cursor.
          const rows = await read(id, start, 0);
          for (const row of rows) {
            if (row.source !== operation) continue;
            const event = explicit(row, start);
            if (event && ['progress', 'text'].includes(event.kind)) return report('info', 'answered');
          }
        }
        if (!active()) return report('debug', 'inactive');
        const { line, state } = draw(previous);
        await storage.set(deckKey, { ...state, attempts: [...seen.slice(-999), mid] });
        return { line, index: state.last };
      });
      if (!item) return;
      if (!active()) return report('debug', 'inactive');
      try {
        await post(target, item.line);
        report('info', 'sent', { item: item.index });
      } catch {
        report('warn', 'send_failed', { item: item.index });
      }
    }
    const timer = schedule(
      () => fire().catch(() => report('warn', 'check_failed')),
      Math.max(0, 3000 - (Date.now() - start)),
    );
    timer.unref?.();
    report('debug', 'armed');
    return {
      admit() {
        admitted = true;
      },
      bind(session, input) {
        id = session;
        operation = input;
      },
      cancel() {
        cancelled = true;
        clearTimeout(timer);
        report('debug', 'cancelled');
      },
    };
  };
}
