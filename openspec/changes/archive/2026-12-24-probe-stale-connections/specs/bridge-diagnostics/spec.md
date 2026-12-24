## ADDED Requirements

### Requirement: 回执超时后检查连接

插件 MUST 在回执（Acknowledgement）超时后主动检查已认证连接，保留单条未知项且不自动重发。

#### Scenario: 连接可用
- **WHEN** 一次或多次超时触发检查并收到匹配响应
- **THEN** 同时只运行一次检查，保留连接并继续后续发送

#### Scenario: 连续失联
- **WHEN** 两次各三秒的心跳（Heartbeat）探测均无响应
- **THEN** 仅终止仍在使用的原连接一次，由企微软件开发工具包（Software Development Kit, SDK）重连，主动断开、连接替换或凭证冲突时取消检查

#### Scenario: 安全定位
- **WHEN** 发生心跳、回执成功、失败、超时、迟到、断开、探测与重连
- **THEN** 按插件全局等级记录固定分类、耗时、状态码或短摘要，不记录正文、原始标识、链接、密钥或异常详情
