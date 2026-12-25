## Why
普通文字的可选属性缺值会导致整批内容无法写入严格的插件存储。两次慢请求只显示同一句等待提示，用户无法判断实际进度。
## What Changes
- 清理可选空缺属性，验证真实积压任务，记录脱敏写入失败阶段。
- 按会话轮换已准备的两百条即时回复。
## Capabilities
### New Capabilities
### Modified Capabilities
- `bridge-diagnostics`：发件箱（Outbox）存储及慢请求提示。
## Impact
检索 delivery、storage.set、工具、补发和等待提示，阅读主规格 bridge-diagnostics 和归档 label-recovered-replies、scope-recovery-by-dispatch、isolate-unknown-receipts。保留原任务按项回执、并行归属及未知隔离。原提示仅在说明和实现出现。涉及源码、生成包、说明、测试及变更集。
External-Skill: exempt。skills 与 .agents/skills 无发布项，构建与说明没有分发技能。
README-Glossary: verified。核对主规格和说明，发件箱、随机排列均为通用概念，无新私域词。
