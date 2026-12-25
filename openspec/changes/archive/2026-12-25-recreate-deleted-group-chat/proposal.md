## Why

用户手动删除群会话后，旧绑定仍指向已删除会话，再次提及机器人时输入失败。若仅按列表缺失重建，临时查询异常会导致同群出现多个会话。

## What Changes

仅新群输入可在确认删除后重建会话。保留群名和输入去重，隔离旧任务，记录脱敏诊断。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `group-titles`：删除后的重建条件和群名保留。

## Impact

影响 src/session.mjs、src/journal.mjs、src/delivery.mjs、构建产物、回归测试和 README。沿用只读数据库权限。
检索主规格和归档中的删除、关闭、重建、群名和回执。group-titles 仍禁止恢复时重建，bridge-diagnostics 保持脱敏，委派及回执规则仍禁止重复交付。
External-Skill: exempt。核对 skills、.agents/skills、插件清单和 README，未分发对外技能。
README-Glossary: verified。复核主规格和术语表，未新增项目术语。
