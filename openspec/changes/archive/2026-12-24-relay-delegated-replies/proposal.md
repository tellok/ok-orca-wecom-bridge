## Why

真实会话中主代理发起委派（Delegation）并答复进度，随后群内追问。子代理完成通知另起轮次（Turn），原任务已被清理，主代理最终结论未入箱。

## What Changes

保留原输入直到可验证的委派完成并交付主代理公开答复，支持插话、重启和重复读取。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 增加委派回传和关联诊断。

## Impact

OpenSpec: required。relay-delegated-replies 修改 src 下 journal、history、session、delivery 模块、生成的 worker.mjs、README、tests 和变更集。延长活跃任务与附件保护期，增加本机只读查询，不变更部署、权限或绑定。
按子代理、回传、关联、history、delivery、session、agent-start 和上述路径检索主规格与归档。已通读 bridge-diagnostics、keep-bridge-online-and-log-delivery 及 trace-video-intake 全部产物，沿用常驻、消息摘要、媒体保护和回执策略，未发现异步归属规则。
External-Skill: exempt。核查 README、插件和包清单、构建脚本，未分发消费方技能，skills/ 和 .agents/skills/ 无候选或误置项。
README-Glossary: verified。主规格和 README 的私域名称及定义保持不变，委派和轮次为通用概念。
