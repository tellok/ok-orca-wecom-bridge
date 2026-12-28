## Why
普通文字转发导致内部静默标记外泄。用户要求所有出站内容仅由四个工具交付，无需逐个配置任务。
## What Changes
- **BREAKING** 停止自动转发正文、定时系统事件和错误提示。保留四个工具、调用编号去重和唯一原会话路由。
- 用同一交付说明指导群输入和绑定群定时运行，保留业务提示词及通知偏好。
## Capabilities
### New Capabilities
无
### Modified Capabilities
- bridge-diagnostics: 显式发送与定时提示词同步
## Impact
检查主规格及归档中的定时、群消息、显式调用。替代 inline-group 和 message-relay 中自动转发部分。保留 group-titles、隐私和无补发约束。涉及插件、面板、工具、测试与文档。
External-Skill: exempt 检查技能目录、构建与发布清单，无对外分发技能。
README-Glossary: verified 无新增专用术语。
