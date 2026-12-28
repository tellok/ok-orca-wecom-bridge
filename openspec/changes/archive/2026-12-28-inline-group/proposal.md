## Why
12 月 28 日验收群在巡检中追加请求，普通文字丢失，独立续轮只显式发了图片。2.0.0 仍按开场来源决定整轮文字。
## What Changes
按已核验的群输入切分获授权的定时轮次，明确续轮工具交付，增加脱敏诊断。
## Capabilities
### New Capabilities
无
### Modified Capabilities
- bridge-diagnostics: 追加输入和续轮文字
## Impact
检索主规格及归档的追加、回传、并发，沿用 message-relay 的可信操作、唯一绑定和无任务跟踪，不恢复旧委派逻辑。仅影响消息判定、工具描述、提示、日志、说明和测试。
External-Skill: exempt 仓库无随包发布或错放的消费技能，检查 README、清单和打包范围。
README-Glossary: verified 无新项目术语。
