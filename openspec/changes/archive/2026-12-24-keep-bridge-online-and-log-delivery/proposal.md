## Why

2026-12-24 17:53:24，Orca 1.4.316 记录 worker reaped after idle period。17:55 群消息未进入会话，随后插件仍为空闲，已处理两条、待处理和待发均为零。工作进程（Worker）被回收后，外部消息无法唤醒已断开的长连接。无法据此断言企微推送了每条消息。

## What Changes

- 用状态栏（Status Bar）展示独立连接状态，让启用中的插件常驻。
- 增加可配置的分级诊断日志（Diagnostic Logs），按输入关联接收、过滤、媒体、插话、历史匹配和回传，保护消息隐私。

## Capabilities

### New Capabilities
- `bridge-diagnostics` 覆盖连接生命周期和消息诊断。

### Modified Capabilities

无。

## Impact

OpenSpec: required。修改 orca-plugin.json、panel.tsx、src 下的连接、诊断、媒体、历史与投递模块、生成的 worker.mjs、tests 和 README，新增常驻资源开销及本地配置。保留身份、权限、绑定和投递语义。

按日志、连接冲突、空闲回收、插话、回执、statusBarItems、agent.status.changed、--now 和上述路径检索主规格与归档。通读 plugin-display-name 及 use-english-plugin-name 全部产物，仅共享提示和面板，保留英文名和中文指引。未找到其他相关变更。核对 tests、.github/workflows 及 README 的即时插入和回执约定。

External-Skill: exempt。skills/、.agents/skills/ 均无消费方技能，README、package.json、构建脚本及发布清单没有分发入口或误置内容。
README-Glossary: verified。核对主规格与 README，Orca WeCom Bridge 的名称和边界不变，日志等级与工作进程均为行业通用术语。
