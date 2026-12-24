## Why

引用视频在零毫秒内出现 media.failed，现有记录不能区分字段缺失、来源拒绝或其他失败。

## What Changes

增加直接和引用视频的分阶段诊断（Diagnostics），沿用插件日志等级和隐私约束。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 增加视频接收与预览诊断。

## Impact

OpenSpec: required。trace-video-intake 修改 src/video.mjs、src/media.mjs、src/diagnostics.mjs、生成的 worker.mjs、tests、README 和变更集，增加日志字段，不改变下载、部署、配置和投递行为。
按媒体处理、限制敏感信息、视频、media.failed、上述路径及能力名检索主规格和归档，通读 bridge-diagnostics 和 keep-bridge-online-and-log-delivery 全部产物，保留等级过滤、短摘要、禁止原始错误的决定，未找到视频专用要求。
External-Skill: exempt。检查 README、package.json、构建脚本和插件清单，未分发消费方技能，skills/ 与 .agents/skills/ 无相关或误置内容。
README-Glossary: verified。比对主规格和 README，媒体处理阶段属于通用概念，未改变插件名称、定义或私域术语集合。
