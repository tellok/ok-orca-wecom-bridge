## Context
按仅转发消息、等待提示、deliveryRule 和 src/media.mjs 检索主规格 bridge-diagnostics 及归档 repair-outbox-and-vary-ack、session-delivery、message-relay、inline-group、explicit-only 的提案、设计、任务和规格。旧轮换提示已移除，沿用最新显式交付及宿主去重。
## Goals / Non-Goals
让群提及的第一句直接可见，不抓取普通文字或恢复随机发送。
## Decisions
在外部正文之前按宿主群类型追加规则，要求主代理先交付首句，再执行或委派。直接回答只发一次。私聊与定时不注入。
## Risks / Trade-offs
模型可能漏调，禁止扫描本地会话兜底。回滚可恢复上一版插件。
External-Skill: exempt。检查 skills、.agents、README 和发布清单，无对外技能，未改工具接口。
README-Glossary: verified。核对 README 与主规格术语表，首句为普通语言，不新增项目概念。
