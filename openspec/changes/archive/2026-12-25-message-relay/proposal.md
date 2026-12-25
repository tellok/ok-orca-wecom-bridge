## Why
插件追踪工作代理和任务结束状态会与宿主调度重复，同文合并也会吞掉用户明确要求的第二次交付。用户要求插件只收发消息，交付时机由模型和宿主决定。

## What Changes
- **BREAKING** 删除委派跟踪、成品目录自动发送与模拟进度。仅转发可核验的直接公开消息、授权定时消息及显式调用。
- 以宿主调用标识去重，保留四个工具，不再返回插件编号。

## Capabilities
### New Capabilities
无
### Modified Capabilities
- bridge-diagnostics: 仅处理消息事件与调用记录
- group-titles: 重建保留群绑定及输入防重，不迁移旧队列

## Impact
读写范围为插件、工具、缓存、说明及测试。按会话、工具、委派、附件、回执检索主规格和归档。session-delivery 与 group-notifications 的唯一绑定、无补发和按群开关继续生效。替代 retain-inline-dispatches、relay-delegated-replies、track-follow-up-dispatch、relay-worker-progress、isolate-attachment-scan 和 repair-outbox-and-vary-ack 中涉及生命周期和自动成品的要求。
External-Skill: exempt 检索仓库技能目录、发布清单与文档未发现分发技能或误置入口。
README-Glossary: verified 仅使用宿主通用字段，无新增项目术语。
