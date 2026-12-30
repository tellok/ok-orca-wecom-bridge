## Context
检索群标题、末六位、补录群名，核对 group-titles 主规格、distinguish-group-titles、session-delivery 和 message-relay 归档及 session、delivery 实现。按本次要求替换旧固定展示规则，保留删除确认和隔离。
## Goals / Non-Goals
原地更新私聊及群聊，不变更路由、消息或定时任务。
## Decisions
按完整标识与类型精确匹配。启动和入站异步查询，合并并发，缓存存入绑定。先核对宿主标题，再在会话串行队列内改名。手工备注优先。签名和授权仅在内存使用。
## Risks / Trade-offs
最近列表有限，缺失保留旧名或使用末位区分。授权失效降级，日志不含原文。回滚可恢复旧包。发布后空闲安装并核验绑定、历史和标题。
External-Skill: exempt。核对 README、发布清单、skills 和 .agents，无对外技能或误置，工具接口不变。
README-Glossary: verified。已核对主规格与 README，无新增项目私域术语。
