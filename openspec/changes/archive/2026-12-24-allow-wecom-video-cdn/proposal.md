## Why

18:49:49 引用视频有地址和密钥，因 blocked_domain 在下载前被拒。主机摘要无法确认具体域名。

## What Changes

允许企微结构化加密视频使用预设域名外的公网内容分发网络（Content Delivery Network, CDN），检查并固定连接目标，记录脱敏结果。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 区分视频来源检查与网络失败。

## Impact

OpenSpec: required。allow-wecom-video-cdn 修改 src/video.mjs、src/diagnostics.mjs、生成的 worker.mjs、tests/video.test.mjs、README 和变更集，扩大加密视频可下载来源，不改变图片、权限、部署和配置。
按视频处理诊断、限制敏感信息、mediaUrl、blocked_domain、路径和能力检索，阅读 bridge-diagnostics 主规格、trace-video-intake 和 keep-bridge-online-and-log-delivery 全部产物，沿用分阶段记录、短摘要和隐私约束。前次只增加日志，本次单独调整来源策略。
External-Skill: exempt。核对 README、构建及插件和包清单，未分发消费方技能，skills/ 和 .agents/skills/ 无相关或误置内容。
README-Glossary: verified。比对主规格与 README，公网下载和地址检查均属通用技术，未改变插件名称或私域术语。
