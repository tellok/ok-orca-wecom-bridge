## Why

群内已收到消息但回执（Acknowledgement）超时，现有日志无法判断之后连接是否仍可用。

## What Changes

沿用全局等级，记录脱敏心跳（Heartbeat）、回执及重连。超时后主动检查，仅在连续无响应时关闭原连接。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 增加探测与连接恢复。

## Impact

OpenSpec: required。probe-stale-connections 涉及 src/worker.mjs、src/health.mjs、worker.mjs、tests、README 和变更集，改变诊断与断线时机，无权限、配置或存储变化。
按连接冲突、心跳、回执、WSClient、diagnosticLevel 和以上路径检索，通读 bridge-diagnostics 和 keep-bridge-online-and-log-delivery、use-orca-log-settings、isolate-unknown-receipts 归档，保留冲突停连、全局等级与逐条隔离。委派与工具安装不参与连接管理。
External-Skill: exempt。检查 README、包与发布清单，无技能分发，skills/ 和 .agents/skills/ 无消费方或误置项。
README-Glossary: verified。主规格与 README 插件名和边界不变，心跳与回执属通用技术概念。
