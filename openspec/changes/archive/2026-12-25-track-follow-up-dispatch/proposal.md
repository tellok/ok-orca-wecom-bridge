## Why
主代理通过命令行向已有子代理追加任务时，历史中可能只有工具回执，缺少启动事件。首轮结束后插件提前清理，后续结论无法回传。
## What Changes
核验两种追加回执，重建委派（Delegation）关系并复用原有通知验证。
## Capabilities
### Modified Capabilities
- `bridge-diagnostics` 支持追加委派和向进行中的任务追问。
## Impact
OpenSpec: required。track-follow-up-dispatch 修改 src/journal.mjs、src/session.mjs、worker.mjs、tests、README 和变更集。增加本机只读调度查询，延长关联任务保护，不改部署、权限或配置。
按上述路径、agent-start、委派后回传主代理答复和投递去重检索，已阅读 bridge-diagnostics、relay-delegated-replies、keep-bridge-online-and-log-delivery 全部产物，沿用身份核验、附件保护和重复读取去重。项目配置免审批并本地提交。
External-Skill: exempt。核对包、插件清单、构建和 README，未分发消费方技能，skills 和 .agents/skills 无候选或误置项。
README-Glossary: verified。主规格与 README 名称一致，工具回执和委派均为通用术语，未引入私域定义。
