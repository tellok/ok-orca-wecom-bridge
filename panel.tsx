import { type JsonValue, atom, Checkbox, read, set, Stack, Text, Select, Button, Input, Image, plugin } from 'orca';
const cacheLimit = atom(''),
  usage = atom('刷新状态可查看缓存用量');
const name = atom(''),
  botId = atom(''),
  secret = atom(''),
  image = atom(''),
  message = atom('请先刷新，选择要接入的 Orca Bot。'),
  busy = atom(false);
const labels = {
  enabled: '自动同步定时任务发送说明',
  start: '任务开始时通知',
  progress: '通知公开执行进度',
  final: '通知最终处理结果',
  unchanged: '无变化时简短通知',
};
const flags = atom<Record<string, boolean>>({}),
  loaded = atom('');
const alias = atom(''),
  group = atom(''),
  groups = atom<{ value: string; label: string }[]>([]);
const bots = atom<{ value: string; label: string }[]>([]);

function isOption(item: JsonValue): item is { value: string; label: string } {
  return (
    !!item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.value === 'string' &&
    typeof item.label === 'string'
  );
}
async function request(action: string, saveFlags = false) {
  if (read(busy)) return;
  set(busy, true);
  try {
    const arg: JsonValue =
      action === 'notifications'
        ? saveFlags
          ? { group: read(group), flags: read(flags) }
          : { group: read(group) }
        : action === 'cache'
          ? Number(read(cacheLimit))
          : action === 'rename'
            ? { group: read(group), alias: read(alias) }
            : action === 'bind'
              ? { name: read(name), botId: read(botId), secret: read(secret) }
              : read(name);
    const response = await plugin.request(action, arg);
    if (!response || typeof response !== 'object') throw Error();
    if ('flags' in response && 'group' in response && response.group === read(group)) {
      const values = response.flags;
      if (values && typeof values === 'object' && !Array.isArray(values)) {
        const current: Record<string, boolean> = {};
        for (const k of Object.keys(labels)) current[k] = values[k] === true;
        set(flags, current);
        set(loaded, read(group));
      }
    }
    if ('usage' in response && typeof response.usage === 'string') set(usage, response.usage);
    if ('limit' in response && typeof response.limit === 'number') set(cacheLimit, String(response.limit));
    if ('groups' in response && Array.isArray(response.groups)) set(groups, response.groups.filter(isOption));
    if ('bots' in response && Array.isArray(response.bots)) set(bots, response.bots.filter(isOption));
    if ('image' in response && typeof response.image === 'string') set(image, response.image);
    if ('error' in response) set(message, String(response.error));
    if ('message' in response) {
      set(message, String(response.message));
      if (action === 'stop' || String(response.message).includes('已保存')) {
        set(image, '');
        set(secret, '');
      }
    }
  } catch {
    set(message, '请求失败，请检查插件运行状态。');
  } finally {
    set(busy, false);
  }
}
export default function Panel() {
  return (
    <Stack>
      <Text>{read(message)}</Text>
      <Button onPress={() => request('status')}>刷新状态与 Bot 列表</Button>
      <Select label="Orca Bot" options={read(bots)} value={read(name)} onChange={(v) => set(name, v)} />
      <Text>一个连接可加入多个群。请先停用使用同一凭证的旧连接。绑定会替换当前连接。</Text>
      <Button disabled={!read(name) || read(busy)} onPress={() => request('qr')}>
        获取企微创建二维码
      </Button>
      {read(image) ? (
        <Stack>
          <Image src={read(image)} size="full" fit="contain" alt="企业微信扫码创建机器人" />
          <Button onPress={() => request('finish')}>完成绑定</Button>
        </Stack>
      ) : null}
      <Text>或使用已有凭证</Text>
      <Input label="企微 Bot ID" value={read(botId)} onChange={(v) => set(botId, v)} />
      <Input label="Secret" type="password" value={read(secret)} onChange={(v) => set(secret, v)} />
      <Button disabled={!read(name) || !read(secret) || !read(botId)} onPress={() => request('bind')}>
        连接已有机器人
      </Button>
      {read(groups).length ? (
        <Stack>
          <Select
            label="已收到消息的群"
            options={read(groups)}
            value={read(group)}
            disabled={read(busy)}
            onChange={(v) => {
              set(group, v);
              set(loaded, '');
              if (v) request('notifications');
            }}
          />
          <Input label="群名" value={read(alias)} onChange={(v) => set(alias, v)} />
          <Button disabled={!read(group) || !read(alias)} onPress={() => request('rename')}>
            设置群名
          </Button>
          {read(group) && read(loaded) === read(group) ? (
            <Stack>
              <Text>
                以下偏好写入本群定时任务的交付说明。只有模型调用工具才会发送。关闭同步会移除托管说明，不会禁用工具。
              </Text>
              {Object.entries(labels).map(([k, label]) => (
                <Checkbox
                  key={k}
                  label={label}
                  checked={read(flags)[k]}
                  disabled={read(busy) || (k !== 'enabled' && !read(flags).enabled)}
                  onChange={(v) => set(flags, { ...read(flags), [k]: v })}
                />
              ))}
              <Button disabled={read(busy)} onPress={() => request('notifications', true)}>
                保存该群通知设置
              </Button>
            </Stack>
          ) : null}
        </Stack>
      ) : null}
      <Button onPress={() => request('mcp')}>为当前 Bot 配置或更新 MCP 工具</Button>
      <Text>{read(usage)}</Text>
      <Input label="媒体缓存上限（MiB）" value={read(cacheLimit)} onChange={(v) => set(cacheLimit, v)} />
      <Text>调低上限会立即清理最近最少使用的已完成附件。正在接收的文件会保留。</Text>
      <Button disabled={!read(cacheLimit) || read(busy)} onPress={() => request('cache')}>
        应用缓存上限
      </Button>
      <Button onPress={() => request('stop')}>断开并清除凭证</Button>
    </Stack>
  );
}
