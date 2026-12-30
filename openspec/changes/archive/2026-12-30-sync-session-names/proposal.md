## Why
不同私聊用户标识前八位相同，群回调也常缺少名称。需要用机器人最近会话里的显示名区分用户和群。
## What Changes
- 在原会话同步企微名称，保留手动备注，查询失败保留缓存。
## Capabilities
### New Capabilities
无
### Modified Capabilities
- group-titles: 从固定后缀改为优先采用人工备注与企微名称。
## Impact
影响会话标题、面板、脱敏日志和本地绑定缓存。增加企微只读请求，沿用现有机器人授权。
