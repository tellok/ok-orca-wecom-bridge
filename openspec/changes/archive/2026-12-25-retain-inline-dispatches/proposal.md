## Why

同一轮次（Turn）内追加的群请求没有独立开场消息，旧版在委派（Delegation）完成前清理了第二条输入的交付凭证，导致五张预览码全部被拒。

## What Changes

按追加输入切分轮次内的委派归属，分别确认完成，保留共享委派的全部相关凭证，增加脱敏日志和回放。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics`：同轮追加输入的委派和完成条件。

## Impact

涉及 src/session.mjs、src/delivery.mjs、构建产物、测试及 README。核对主规格、归档中追加委派、委派生命周期、分任务补发和回执隔离。仍按已核实的委派、发送方和会话关联，不按群或执行者推断完成。
External-Skill: exempt。核对 skills、.agents/skills、清单和 README，未分发对外技能。
README-Glossary: verified。复核主规格和术语表，沿用既有概念。
