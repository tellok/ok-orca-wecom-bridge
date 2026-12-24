import { generateReqId, WsCmd } from '@wecom/aibot-node-sdk';

// SDK 1.0.7 exposes neither heartbeat acknowledgements nor a public probe.
// Observe only this client's manager. Leave its heartbeat counter and backoff intact.
export function connectionHealth(log) {
  let socket,
    manager,
    timer,
    attempt = 0;
  const pending = new Map();
  function reset() {
    clearTimeout(timer);
    attempt = 0;
    socket = undefined;
    pending.clear();
  }
  function active() {
    return socket && manager.ws === socket && socket.readyState === 1 && !manager.isManualClose;
  }
  function probe() {
    if (!active()) return;
    if (attempt === 2) {
      const stale = socket;
      reset();
      log('warn', 'sdk.probe.stale');
      stale.terminate();
      return;
    }
    attempt++;
    timer = setTimeout(probe, 3000);
    timer.unref?.();
    try {
      manager.send({ cmd: WsCmd.HEARTBEAT, headers: { req_id: generateReqId(WsCmd.HEARTBEAT) } });
      log('info', 'sdk.probe.sent', { attempt });
    } catch {
      log('warn', 'sdk.probe.send_failed', { attempt });
    }
  }
  function warn(message) {
    if (typeof message !== 'string') return;
    if (message.startsWith('No heartbeat ack received for ')) return log('warn', 'sdk.heartbeat.missed');
    const request = /^Reply ack timeout \(\d+ms\) for reqId: (.+)$/.exec(message)?.[1];
    if (!request || !active()) return;
    const item = pending.get(request);
    if (item) item.late = true;
    log('warn', 'sdk.ack.timeout', { request, ms: item && Date.now() - item.start });
    if (!attempt) probe();
  }
  function received(frame) {
    const request = frame?.headers?.req_id;
    const item = pending.get(request);
    if (!item || !Number.isSafeInteger(frame.errcode) || !active()) return;
    pending.delete(request);
    const fields = { request, ms: Date.now() - item.start, code: frame.errcode };
    const event = item.ping ? 'sdk.heartbeat' : item.late ? 'sdk.ack.late' : 'sdk.ack';
    log(frame.errcode || item.late ? 'warn' : 'debug', event, fields);
    if (attempt) {
      clearTimeout(timer);
      log('info', 'sdk.probe.responsive', { attempt, ms: fields.ms });
      attempt = 0;
    }
  }
  function attach(client) {
    manager = client.wsManager;
    if (typeof manager?.send !== 'function' || typeof manager.handleFrame !== 'function') {
      log('warn', 'sdk.probe.unavailable');
      return;
    }
    const { send, handleFrame } = manager;
    manager.send = function (frame) {
      const result = send.call(this, frame);
      const request = frame?.headers?.req_id;
      if (active() && typeof request === 'string') {
        if (pending.size >= 256) pending.delete(pending.keys().next().value);
        const ping = frame.cmd === WsCmd.HEARTBEAT;
        pending.set(request, { start: Date.now(), ping });
        if (ping) log('debug', 'sdk.heartbeat.sent', { request });
      }
      return result;
    };
    manager.handleFrame = function (frame) {
      received(frame);
      return handleFrame.call(this, frame);
    };
    client.on('connected', () => manager.ws?.once?.('close', (code) => log('warn', 'sdk.closed', { code })));
    client.on('authenticated', () => {
      reset();
      if (typeof manager.ws?.terminate === 'function') socket = manager.ws;
      else log('warn', 'sdk.probe.unavailable');
    });
    client.on('disconnected', reset);
    client.on('event.disconnected_event', reset);
  }
  return {
    logger: {
      info() {},
      debug() {},
      warn,
      error(message) {
        if (message === 'WebSocket error:') log('error', 'sdk.transport.error');
        if (message === 'Failed to send heartbeat:') log('warn', 'sdk.heartbeat.send_failed');
        if (message?.startsWith?.('Authentication failed:')) log('error', 'sdk.auth.failed');
      },
    },
    attach,
    reset,
  };
}
