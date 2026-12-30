import { directory } from './names.mjs';
import { synchronizer } from './schedules.mjs';
import { connectionHealth } from './health.mjs';
import { diagnostics } from './diagnostics.mjs';
import { mediaCache, validLimit, MiB } from './cache.mjs';
import { installMcp, listen } from './ipc.mjs';
import { base } from './media.mjs';
import { WSClient } from '@wecom/aibot-node-sdk';
import QRCode from 'qrcode';
import { resolveBot, cli } from './session.mjs';
import { bridge } from './delivery.mjs';
const noop = () => {};
let stop = noop;
export function deactivate() {
  stop();
}
async function api(query) {
  const res = await fetch('https://work.weixin.qq.com/ai/qc/' + query, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw Error('企微请求失败');
  return (await res.json()).data;
}
export default async function activate(orca) {
  let connection,
    qr,
    warning = '',
    closed = false;
  const diagnostic = await diagnostics(orca);
  const { log } = diagnostic;
  log('info', 'worker.started');
  const status = async (text, tone = 'neutral') => {
    try {
      await orca.host.call('statusBar.update', { id: 'connection', text: 'WeCom Bridge · ' + text, tone });
    } catch {
      log('warn', 'status.update_failed');
    }
  };
  const cache = await mediaCache(base, orca.storage);
  const sweep = setInterval(
    () =>
      cache.sweep().catch(() => {
        log('warn', 'cache.sweep_failed');
        warning = '缓存清理失败，请检查目录权限';
      }),
    60000,
  );
  const handle = (key, fn) =>
    orca.panels.handle(key, async (arg) => {
      try {
        return await fn(arg);
      } catch {
        log('error', 'panel.' + key + '_failed');
        return { error: '操作失败，请检查网络、Bot 名称和 Orca 版本。' };
      }
    });
  const disconnect = () => {
    if (connection) {
      const old = connection;
      connection = null;
      log('info', 'connection.closed');
      clearInterval(old.timer);
      clearInterval(old.policyTimer);
      old.close?.();
      old.health.reset();
      old.ws.disconnect();
    }
  };
  const subscription = orca.events.on('agent.status.changed', (event) => {
    const c = connection;
    if (c?.ws.isConnected && !c.conflict) c.router.event(event).catch(() => log('warn', 'event.failed'));
  });
  stop = () => {
    log('info', 'worker.stopped');
    subscription?.dispose();
    diagnostic.dispose();
    clearInterval(sweep);

    closed = true;
    disconnect();
    qr = null;
  };
  async function connect({ botId, secret, name }) {
    const bot = await resolveBot(name);
    if (!secret || !botId || closed) throw Error('凭证缺失');
    if (connection?.schedules && !(await connection.schedules.sync(true))) throw Error('旧绑定说明未清理');
    disconnect();
    const health = connectionHealth(log);
    const ws = new WSClient({ botId, secret, logger: health.logger });
    health.attach(ws);
    const current = { ws, health, name: bot.id, state: '正在连接' };
    const alive = () => connection === current && !closed;
    connection = current;
    log('info', 'connection.start');
    void status('连接中');
    const router = bridge({
      bot,
      account: botId,
      lookup: directory(botId, secret),
      ws,
      storage: orca.storage,
      cache,
      alive,
      connected: () => alive() && ws.isConnected && !current.conflict,
      log,
    });
    current.router = router;
    current.schedules = synchronizer({ bot, router, log, alive });
    await router.restore();
    try {
      current.close = await listen(bot.id, router.submit);
      if (!alive()) {
        current.close();
        return;
      }
    } catch {
      log('warn', 'mcp.unavailable');
      warning = 'MCP 本机通道不可用，请检查本机工具，消息无法发出';
    }

    observeConnection(current, {
      botId,
      alive,
      log,
      status,
      onInputError: () => {
        warning = '有输入失败，请检查原会话';
      },
    });
    if (!alive()) return;
    current.timer = setInterval(() => {
      if (!current.conflict && ws.isConnected) router.poll().catch(() => log('warn', 'poll.failed'));
    }, 3000);
    current.policyTimer = setInterval(() => {
      if (alive() && !current.conflict && ws.isConnected) {
        void current.schedules.sync();
        void router.syncNames();
      }
    }, 60000);
    ws.connect();
    void router.syncNames();
  }
  async function bind(args) {
    await connect(args);
    await orca.secrets.set('connection', JSON.stringify({ ...args, name: connection.name }));
    return { message: '配置已保存，请刷新连接状态。' };
  }
  handle('mcp', async () => {
    const id = connection?.name;
    if (!id || !connection.close) return { message: '请先绑定并连接机器人。' };
    const file = await installMcp(import.meta.url, base);
    const tools = await cli('bot', 'tools', '--bot', id);
    const command = 'node "' + file + '" ' + id;
    const old = tools.own.find((t) => t.name === 'wecom-bridge');
    if (old && (!old.detail?.includes(file) || !old.detail?.includes(id)))
      return { message: '同名工具已存在，请先核实配置。' };
    if (!old) await cli('bot', 'tools', 'add', command, '--bot', id, '--name', 'wecom-bridge');
    return { message: '已配置本机 MCP 工具，请刷新 Bot 工具列表。' };
  });
  handle('notifications', async ({ group, flags }) => {
    const current = connection;
    const result = await current.router.settings(group, flags);
    if (flags && !(await current.schedules.sync()))
      return { ...result, message: '偏好已保存，部分任务未同步，请检查诊断日志。' };
    return result;
  });
  handle('rename', async ({ group, alias }) => {
    if (!connection) throw Error();
    await connection.router.rename(group, alias);
    return { message: '群名已保存，刷新后可查看。' };
  });
  function summary({ bytes, limit, protectedBytes }) {
    return {
      limit,
      usage:
        '媒体缓存 ' +
        (bytes / MiB).toFixed(1) +
        ' / ' +
        limit +
        ' MiB · 使用中 ' +
        (protectedBytes / MiB).toFixed(1) +
        ' MiB' +
        (bytes > limit * MiB ? '，接收结束后继续清理' : ''),
    };
  }
  handle('cache', async (value) => {
    if (!validLimit(value)) return { error: '缓存上限请输入 1 至 102400 的整数，单位 MiB。' };
    return { ...summary(await cache.resize(value)), message: '已应用缓存上限。' };
  });
  handle('status', async () => ({
    ...summary(await cache.stats()),
    groups: (await connection?.router.groups()) || [],
    message: [
      connection?.state || '未连接',
      warning,
      connection?.schedules?.warning(),
      ...(connection?.router.status() || []),
    ]
      .filter(Boolean)
      .join('\n'),
    bots: (await cli('bot', 'list')).bots.filter((b) => !b.paused).map((b) => ({ value: b.id, label: b.name })),
  }));
  handle('stop', async () => {
    const cleaned = await connection?.schedules?.sync(true);
    disconnect();
    qr = null;
    void status('未连接');
    await orca.secrets.delete('connection');
    return { message: cleaned === false ? '已断开，部分任务说明未移除，请检查原任务。' : '已断开并清除凭证' };
  });
  handle('bind', (args) => {
    qr = null;
    return bind(args);
  });
  handle('qr', async (name) => {
    const bot = await resolveBot(name);
    const data = await api('generate?source=wecom_cli_external&plat=1');
    if (!data?.scode || !data.auth_url) throw Error();
    qr = { code: data.scode, name: bot.id };
    return {
      image: await QRCode.toDataURL(data.auth_url, { width: 320 }),
      message: '请用手机企业微信扫码确认，然后点击完成绑定。',
    };
  });
  handle('finish', async () => {
    const pending = qr;
    if (!pending) return { message: '请先获取二维码。' };
    const data = await api('query_result?scode=' + encodeURIComponent(pending.code));
    if (qr !== pending || !data) throw Error();
    if (data.status !== 'success')
      return {
        message: /expire|cancel|fail|error/.test(data.status)
          ? '已过期或取消，请重新获取。'
          : '等待手机确认，请稍后再点完成绑定。',
      };
    qr = null;
    return bind({ name: pending.name, botId: data.bot_info.botid, secret: data.bot_info.secret });
  });
  const saved = await orca.secrets.get('connection');
  if (!saved) void status('未连接');
  if (saved)
    try {
      await connect(JSON.parse(saved));
    } catch {
      log('error', 'connection.restore_failed');
      void status('恢复失败', 'danger');
      warning = '恢复连接失败，请重新绑定';
    }
}

export function acceptsMessage(b) {
  return ['text', 'image', 'mixed', 'video'].includes(b?.msgtype);
}

export function observeConnection(current, { botId, alive, log, status, onInputError }) {
  const { ws, router } = current;
  const change = (state, label, tone, severity, event, code) => {
    current.state = state;
    log(severity, event, { code });
    void status(label, tone);
  };
  ws.on('authenticated', () => {
    if (alive() && !current.conflict) {
      change('在线', '在线', 'success', 'info', 'connection.online');
      void current.schedules?.sync();
      router.poll().catch(() => log('warn', 'poll.failed'));
    }
  });
  ws.on('reconnecting', (attempt) => {
    if (!alive() || current.conflict) return;
    current.state = '正在重连';
    log('warn', 'connection.reconnecting', { attempt });
    void status('重连中', 'warning');
  });
  ws.on('disconnected', () => {
    if (alive() && !current.conflict) change('连接中断', '中断', 'warning', 'warn', 'connection.lost');
  });
  ws.on('error', (error) => {
    if (alive() && !current.conflict)
      change('连接异常，请核对凭证', '异常', 'danger', 'error', 'connection.error', error?.code);
  });
  ws.on('event.disconnected_event', () => {
    if (alive()) {
      current.conflict = true;
      change('连接冲突，请先停止重复连接', '连接冲突', 'danger', 'error', 'connection.conflict');
      ws.disconnect();
    }
  });
  ws.on('message', (frame) => {
    const b = frame?.body;
    if (!alive() || current.conflict) return log('debug', 'input.inactive');
    if (b?.aibotid && b.aibotid !== botId) return log('warn', 'input.wrong_bot');
    if (!acceptsMessage(b)) return log('warn', 'input.unsupported', { message: b?.msgid });
    router.receive(b).catch(() => {
      log('warn', 'input.rejected', { message: b.msgid });
      onInputError();
    });
  });
}
