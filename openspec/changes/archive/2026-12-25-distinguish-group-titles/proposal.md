## Why

不同群标识符（Identifier, ID）前八位相同，用户难以区分会话。

## What Changes

群标题和面板统一显示末六位，迁移已有标题，保留别名和历史。

## Capabilities

### New Capabilities
- `group-titles`：群会话标题与迁移。

### Modified Capabilities

无。

## Impact

影响 src/session.mjs、src/delivery.mjs、测试和 README。完整标识符仍用于路由（Routing），不改权限和部署。
检索主规格及归档中的群聊、群名、别名、标题、route、ensureRoom 和 rename，核对 bridge-diagnostics、plugin-display-name 和 relay-delegated-replies。前两项约束诊断和插件名称，后者要求避免重发历史，未规定群标题格式。
External-Skill: exempt。检查 skills、.agents/skills、插件清单和 README，未发现分发的对外技能或误置入口。
README-Glossary: verified。主规格和 README 术语表中的项目概念未变化，群名和标识符均为通用概念。
