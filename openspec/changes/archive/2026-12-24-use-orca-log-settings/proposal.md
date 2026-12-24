## Why

侧栏把日志等级（Log Level）放在机器人绑定操作之间，容易误解为单个机器人的选项。使用 Orca 原生插件设置统一管理。

## What Changes

- 原生设置展示五档选择，保留旧值，运行中响应变化，移除侧栏修改入口。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 调整等级入口、保存方式和升级行为。

## Impact

OpenSpec: required。use-orca-log-settings 修改 orca-plugin.json、panel.tsx、src/diagnostics.mjs、src/worker.mjs、生成的 worker.mjs、tests、README 及变更集。新增 settings:own，升级可能需要重新授权，无部署或绑定变化。
按日志等级、调整等级、diagnosticLevel、logLevel、settings:own 和上述路径检索主规格与归档。通读 bridge-diagnostics、plugin-display-name 和 keep-bridge-online-and-log-delivery、use-english-plugin-name、trace-video-intake、relay-delegated-replies 产物。替换原面板配置约定，保留英文名、身份、过滤、回传与隐私边界。新增权限来自设置能力，独立于历史改名。
External-Skill: exempt。检查 README、package.json、构建脚本和清单，无消费方技能分发，skills/ 与 .agents/skills/ 无相关或误置内容。
README-Glossary: verified。核对主规格与 README，原生设置和日志等级均为通用概念，插件名及私域定义不变。
