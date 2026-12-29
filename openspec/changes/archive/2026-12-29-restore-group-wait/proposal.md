## Why
群成员无法分辨机器人正在准备还是遗漏了请求。本次实测从提及到首次群进度相隔四十二秒，需在模型尚未回应时给出快速确认。
## What Changes
- 恢复群内三秒等待提示。业务消息继续只走四个工具。
## Capabilities
### New Capabilities
无
### Modified Capabilities
- bridge-diagnostics: 仅转发消息新增等待提示例外。
## Impact
群消息入站、只读查询、本机轮换状态和脱敏日志。不改变工具参数与定时任务。
