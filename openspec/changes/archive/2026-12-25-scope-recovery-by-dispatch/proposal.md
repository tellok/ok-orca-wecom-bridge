## Why
同一请求可启动多个独立委派（Dispatch），最后一个委派的结论成功并不能证明其他委派的结论也已送达。共用轮次也无法推断各项工作均已完成。
## What Changes
- 按委派拆分成功证据，对共享进度核对所有关联结论。
## Capabilities
### New Capabilities
### Modified Capabilities
- `bridge-diagnostics`：多委派补发边界。
## Impact
按补发、回执、委派及 delivery、session 检索主规格 bridge-diagnostics、归档 label-recovered-replies、relay-worker-progress 和 isolate-unknown-receipts，保持未知项隔离、唯一归属和分段确认。涉及源文件、生成包、说明、测试及变更集。
External-Skill: exempt。skills 和 .agents/skills 均不存在，构建及说明无对外技能分发。
README-Glossary: verified。核对主规格及说明，沿用既有委派编号，无新私域术语。
