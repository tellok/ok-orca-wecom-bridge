## Why
引用图片在零毫秒内失败。旧代码拒绝预设域名外的图片且未记录阶段，无法与缺少地址区分。直接发送和引用同类附件应当执行相同的安全检查与诊断。
## What Changes
让结构化图片复用视频的受限下载，补全脱敏诊断（Diagnostics）。
## Capabilities
### Modified Capabilities
- `bridge-diagnostics` 统一媒体下载及失败分类。
## Impact
OpenSpec: required。share-media-download 修改 src/video.mjs、media.mjs、diagnostics.mjs、worker.mjs 产物、tests、README 及变更集，扩大加密图片来源，保持权限和配置。项目配置关闭审批并启用本地提交。
按 mediaUrl、media.failed、视频处理诊断、额外公网来源及上述路径检索，阅读 bridge-diagnostics 和 allow-wecom-video-cdn、trace-video-intake、keep-bridge-online-and-log-delivery 全部产物。沿用固定公网连接、分级摘要和隐私限制，替换历史上仅视频可用的规则。
External-Skill: exempt。检查 README、包及插件清单、构建脚本，未分发消费方技能，skills 和 .agents/skills 均无候选或误置。
README-Glossary: verified。比对主规格与 README，下载和诊断均为通用概念，项目名称与私域定义不变。
