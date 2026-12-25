## Why
失败恢复后无法辨认原请求，迟到的进度可能覆盖已送达的结论。

## What Changes
- 为文字补发附原请求时间、短摘要与类别，按任务和成功回执（Acknowledgement）跳过过时进度。
- 保留未知回执隔离，不猜正文，不引入模型调用。

## Capabilities
### New Capabilities
### Modified Capabilities
- `bridge-diagnostics`：补发来源和过期进度处理。

## Impact
src/delivery.mjs、src/session.mjs、src/journal.mjs、tests、README、变更集（Changeset）。按发件箱、委派、附件、回执、resolve 与路径检索 bridge-diagnostics 和归档 isolate-unknown-receipts、relay-worker-progress、isolate-attachment-scan，保留按项确认、委派等待、附件隔离和去重。
External-Skill: exempt。检查 skills、.agents/skills、说明及构建分发，未发布技能，无消费方副本。
README-Glossary: verified。核对主规格与说明，复用任务和投递标识，补发与回执属于通用概念。
