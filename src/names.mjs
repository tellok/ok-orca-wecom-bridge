import { createHash, randomBytes } from 'node:crypto';

// Same signed bootstrap and read-only endpoint as WeCom's message aibot sessions list.
export function directory(botId, secret, request = fetch) {
  let token;
  async function post(path, body, authorization) {
    const response = await request('https://qyapi.weixin.qq.com' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: {
        'Content-Type': 'application/json',
        ...(authorization && { Authorization: 'Bearer ' + authorization }),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Object.assign(Error('企微请求失败'), { code: response.status });
    const data = await response.json();
    if (data.errcode) throw Object.assign(Error('企微业务错误'), { code: data.errcode });
    return data;
  }
  return async () => {
    if (!token) {
      const time = Math.floor(Date.now() / 1000);
      const nonce = 'cli_' + Date.now() + '_' + randomBytes(4).toString('hex');
      const signature = createHash('sha256')
        .update(secret + botId + time + nonce)
        .digest('hex');
      const auth = await post('/cgi-bin/aibot/cli/get_cli_config', {
        bot_id: botId,
        time,
        nonce,
        signature,
        bind_source: 1,
      });
      if (typeof auth.token !== 'string' || !auth.token) throw Error('没有授权');
      token = auth.token;
    }
    try {
      const data = await post('/cli/message/aibot/sessions/list', {}, token);
      const inner = JSON.parse(data.results_json);
      if (inner.error?.code) throw Object.assign(Error('查询失败'), { code: inner.error.code });
      const list = JSON.parse(inner.result).sessions;
      if (!Array.isArray(list)) throw Error('无会话列表');
      return list;
    } catch (error) {
      token = undefined;
      throw error;
    }
  };
}

// Fetch outside the delivery lock. Re-read each binding after acquiring its lock.
export function nameSync({ lookup, rooms, serial, load, save, alive, log, ensure, bot, valid }) {
  let running,
    retryAt = 0,
    refreshAt = 0,
    again = false;
  async function refresh() {
    const now = Date.now();
    const index = new Map();
    try {
      const rows = await lookup();
      for (const row of rows) {
        if (
          !['group', 'single'].includes(row?.chat_type) ||
          typeof row.chat_id !== 'string' ||
          typeof row.chat_name !== 'string'
        )
          continue;
        const name = row.chat_name
          .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
          .trim()
          .slice(0, 100);
        const key = row.chat_type + ':' + row.chat_id;
        if (name) index.set(key, index.has(key) ? null : name);
      }
      refreshAt = now + 15 * 60_000;
      log('info', 'names.loaded', { rows: rows.length });
    } catch (error) {
      retryAt = now + 60_000;
      log('warn', 'names.lookup_failed', { code: error?.code });
    }
    const all = await rooms();
    for (const { key, id } of all) {
      if (!alive()) return;
      if (!id || all.filter((r) => r.id === id).length !== 1) continue;
      await serial(key, async () => {
        const r = await load(key);
        if (!alive() || !r || r.key !== key || r.id !== id || r.rebuilding || !valid(r)) return;
        const before = JSON.stringify(r);
        const name = index.get((r.group ? 'group:' : 'single:') + r.target);
        if (name) r.wecomName = name;
        else log('debug', r.wecomName ? 'names.cached' : 'names.missing', { room: key });
        const prior = r.named || r.title;
        if (!r.alias && r.wecomName) r.title = '企业微信-' + (r.group ? '群聊-' : '私聊-') + r.wecomName;
        else if (!r.alias && !r.group && r.title === '企业微信-私聊-' + r.target.slice(0, 8))
          r.title = '企业微信-私聊-' + r.target.slice(-8);
        const candidate = { ...r };
        try {
          await ensure(bot, candidate, undefined, prior);
        } catch {
          if (name && JSON.stringify({ ...r, title: prior }) !== before) await save({ ...r, title: prior });
          log('warn', 'names.unavailable', { room: key });
          return;
        }
        if (!alive()) return;
        if (JSON.stringify(candidate) !== before) await save(candidate);
        log(
          'info',
          candidate.alias ? 'names.manual' : candidate.title === prior ? 'names.unchanged' : 'names.updated',
          { room: key },
        );
      }).catch(() => log('warn', 'names.sync_failed', { room: key }));
    }
  }
  return function sync(force = false) {
    if (!lookup || !alive() || Date.now() < retryAt || (!force && Date.now() < refreshAt)) return;
    if (running) {
      again ||= force;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await refresh();
      } while (again && alive() && Date.now() >= retryAt);
    })()
      .catch(() => log('warn', 'names.sync_failed'))
      .finally(() => {
        running = undefined;
      });
    return running;
  };
}
