## Why
升级后两项活跃输入恢复正常，历史匹配到第四条公开答复，但其中一个附件目录缺失，扫描抛错使整批文字从未进入发件箱。
## What Changes
隔离自动扫描错误，保留文字投递和已入箱附件的回执（Acknowledgement）保护。
## Capabilities
### Modified Capabilities
- `bridge-diagnostics` 附件目录异常不阻断文字。
## Impact
OpenSpec: required。isolate-attachment-scan 修改 src/delivery.mjs、worker.mjs、tests、README 和变更集。无权限、配置和部署变化，项目配置免审批并自动提交。
按附件保护、隔离单条未知回执、delivery.failed.outputs、images 和投递路径检索，已读 bridge-diagnostics、relay-worker-progress、isolate-unknown-receipts、relay-delegated-replies 全部产物，保留身份过滤、重启恢复、未知回执隔离及去重。
External-Skill: exempt。包、构建、插件清单、README 未分发消费方技能，skills 与 .agents/skills 无候选或误置项。
README-Glossary: verified。比对主规格与 README，目录扫描是通用术语，私域名称未变化。
