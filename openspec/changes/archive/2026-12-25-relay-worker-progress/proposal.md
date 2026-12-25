## Why
两次子代理中途汇报只带消息编号和正文，没有完成载荷。插件持续等待却忽略了随后的两轮主代理答复，四条公开消息未进入发件箱。
## What Changes
按调度库的委派（Delegation）来源验证中途消息，区分进度与完成，保留独立答复并防止重复轮询重发。
## Capabilities
### Modified Capabilities
- `bridge-diagnostics` 覆盖委派期间的进度回传和任务清理。
## Impact
OpenSpec: required。relay-worker-progress 修改 src/journal.mjs、session.mjs、delivery.mjs、worker.mjs、README、tests 和变更集。仅增加本机只读查询和诊断，不增加权限。项目配置免审批且自动提交。
按委派后回传主代理答复、回执隔离、mail-notice、dispatch、上述路径和去重检索。阅读 bridge-diagnostics、relay-delegated-replies、track-follow-up-dispatch、isolate-unknown-receipts 全部产物，保留身份核验、活跃附件保护、未知回执不自动重试规则。
External-Skill: exempt。检查 README、包和插件清单及构建脚本，未分发消费方技能，skills 与 .agents/skills 无候选或误置项。
README-Glossary: verified。比对主规格与 README，状态通知和轮次是行业通用概念，私域名称及定义不变。
