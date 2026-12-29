## Context
按等待提示、群提及首句、仅转发消息、openers、delivery 和 journal 阅读 bridge-diagnostics 主规格，复查 repair-outbox-and-vary-ack、session-delivery、message-relay、inline-group、explicit-only、group-first-progress 全套归档。按用户要求仅恢复旧版固定文案，保留显式发送、并发隔离和不补发。
## Goals / Non-Goals
群成员及时知道消息已收到。禁止抽取普通回复，不更改定时与私聊。
## Decisions
从收到消息计时，按群和消息去重。到期核验主会话工具的宿主输入编号，包含同轮追加。只读取标识和工具记录。轮换状态及尝试标记先持久化，不持锁等待网络。
## Risks / Trade-offs
工具记录落库滞后可能多发一句等待提示。断开、输入失败和查询异常保守跳过。回滚可恢复前版，旧状态不触发补发。
External-Skill: exempt。检查 skills、.agents、README 和发布清单，无对外技能，不改变工具接口。
README-Glossary: verified。对照主规格与 README，等待提示沿用通常含义，不产生项目术语。
