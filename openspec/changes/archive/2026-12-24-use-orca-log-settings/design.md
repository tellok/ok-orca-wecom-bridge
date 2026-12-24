## Context

已核对 Orca 1.4.316 生成类型及[清单说明](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md#settingcontribution)。声明默认值会掩盖未设置状态。变更通知（Change Notification）只包含键。

## Goals / Non-Goals

等级属于本机插件，全部连接共用。宿主管理展示和持久化，插件过滤，其他日志与缓存行为不变。

## Decisions

清单不填 default，首次读取未设置时以有效旧值或 info 初始化。原生值优先，成功后清除旧键。按键监听并重新读取，丢弃过期响应，停用时释放订阅。读写故障不阻塞投递。

## Risks / Trade-offs

新增权限可能需要宿主重新授权。升级后降级旧版本无法读取原生值，需在旧侧栏重设。
