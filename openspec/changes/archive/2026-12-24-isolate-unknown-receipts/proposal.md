## Why

实机首条进度已到群但回执（Acknowledgement）超时，会话暂停使后续主代理答复与预览图滞留。

## What Changes

按投递项隔离未知结果，继续处理后续输出，逐条确认或重发，升级保留旧待核实项。排除独立的 Viewed image 工具占位文字。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 增加逐条回执恢复和输出过滤要求。

## Impact

OpenSpec: required。isolate-unknown-receipts 涉及 src/delivery.mjs、src/session.mjs、worker.mjs、tests、README 和变更集，改变发件箱存储、侧栏选择值及恢复策略，无新增权限或部署依赖。
按回执、投递、委派、unknown、outbox、Viewed image 和以上路径检索，通读 bridge-diagnostics 及 keep-bridge-online-and-log-delivery、relay-delegated-replies、bundle-standalone-mcp、use-orca-log-settings 归档。沿用脱敏、身份、去重和缓存保护，按用户决定取代整个会话暂停的旧策略。工具占位文字不属于公开进度。
External-Skill: exempt。核对包和插件清单、构建及 README，无分发技能，skills/ 与 .agents/skills/ 无消费方或误置项。
README-Glossary: verified。核对主规格与 README，回执与发件箱是行业通用概念，不改变私域名称或定义。
