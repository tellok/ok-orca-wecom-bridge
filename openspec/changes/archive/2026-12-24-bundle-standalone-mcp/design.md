## Context

模型上下文协议（Model Context Protocol, MCP）服务启动读取相邻版本清单（Manifest）。面板原先只复制脚本，安装目录不存在清单。

## Goals / Non-Goals

确保安装目录可独立启动，不代替用户处理未知回执，不改变队列策略。

## Decisions

配置时从同一插件目录先复制清单再复制脚本，失败中止注册。保持版本随发布清单更新，避免将版本常量写入受版本控制的构建产物。复用安装函数测试真实标准输入输出（Standard Input/Output, stdio）握手和图片入箱。

## Risks / Trade-offs

已有安装需重新配置和重启工具。清单不含绑定数据。回退后旧版可读取已有副本，但版本可能滞后。
