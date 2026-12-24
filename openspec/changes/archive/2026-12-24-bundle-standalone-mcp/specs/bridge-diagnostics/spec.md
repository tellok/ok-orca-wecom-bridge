## ADDED Requirements

### Requirement: 主动投递工具独立安装

插件 MUST 在配置和更新模型上下文协议（Model Context Protocol, MCP）工具时同步安装脚本及其版本清单。

#### Scenario: 在独立目录启动发图工具
- **WHEN** 使用面板配置或更新工具后从没有仓库文件的目录启动服务
- **THEN** 服务使用安装包清单版本完成握手，能将有效图片提交原会话发件箱，不将入箱视为送达
