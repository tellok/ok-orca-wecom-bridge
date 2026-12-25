## Why
同一群会话分两套调用，消息凭证失效会阻断交付。用户要求取消补发，按会话统一。

## What Changes
- **BREAKING** 模型上下文协议（MCP）仅保留四个发送工具，移除消息令牌和补发操作。
- 保留定时选项、并行归属、去重和脱敏诊断，手动回复私有。

## Capabilities
### New Capabilities
无
### Modified Capabilities
- bridge-diagnostics: 统一会话投递，发送至多一次。

- group-titles: 区分常规改名时保留待发与跨主版本废弃旧队列。

## Impact
涉及插件、面板、独立工具、历史匹配和存量队列。已检索归档，沿用 group-notifications 和 retain-inline-dispatches 的来源检查，替代 isolate-unknown-receipts、label-recovered-replies 和 scope-recovery-by-dispatch 的恢复规则。
External-Skill: exempt 仓库无分发技能
README-Glossary: verified 无新增私有术语
