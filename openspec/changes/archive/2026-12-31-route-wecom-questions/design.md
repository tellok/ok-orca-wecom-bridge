## Context
按显式交付、独立续轮、群提及检索 bridge-diagnostics、group-first-progress 和 explicit-only 归档，核对 media、policy、mcp 与事项提问调用。现有说明只覆盖进度和结果。
## Goals / Non-Goals
企微请求由原发件人在原会话确认。保留本机授权与内部协作。
## Decisions
外部正文之前明确发件人和场景，续轮由主代理用文本工具提问，记录待确认事项并结束当前轮，按原会话、发送者和事项恢复。文本工具描述复用规则，定时任务不假定存在发件人。
## Risks / Trade-offs
提示不能强制拦截宿主命令，不读取或转发本地提问。无对应答复时保持暂停。
External-Skill: exempt。核对 README、分发清单、skills 与 .agents，无对外技能，工具参数不变。
README-Glossary: verified。核对主规格与 README，无新增项目私域术语。
