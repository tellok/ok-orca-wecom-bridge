## Why

实机主动发图在握手前因缺少插件清单（Plugin Manifest）报 ENOENT。仓库根目录测试借用了旁边的清单。

## What Changes

配置或更新模型上下文协议（Model Context Protocol, MCP）工具时同步安装版本清单，在独立目录验证启动和图片入箱。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics` 补充主动投递工具安装要求。

## Impact

OpenSpec: required。bundle-standalone-mcp 修改 src/worker.mjs、src/ipc.mjs、生成文件 worker.mjs 与 mcp.mjs、tests/events.test.mjs、README 和变更集，新增本机工具目录的清单副本，保留注册命令、权限和回执暂停策略。
按发图、MCP、mcp.mjs、握手、清单、回传及上述路径检索主规格和归档。通读 bridge-diagnostics、plugin-display-name、use-english-plugin-name、keep-bridge-online-and-log-delivery、relay-delegated-replies 相关全部产物。保留原身份、消息归属和发件箱策略，未找到独立安装约束。
External-Skill: exempt。检查 README、包和插件清单、构建脚本，无消费方技能分发，skills/ 与 .agents/skills/ 无相关或误置项。
README-Glossary: verified。比对主规格和 README，清单与握手属于通用技术，插件名称和私域映射不变。
