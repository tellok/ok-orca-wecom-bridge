## Why

现有群消息回传依赖原输入的凭证。定时巡检不会创建企微输入，群内看不到启动、进展和结论，操作者在群会话内明确要求主动通知也无法发送。

## What Changes

新增按群授权的定时通知及三种主动通知工具。手动输入及普通回复不自动外发，不接受模型传入群号或旧凭证。沿用发件箱和回执核实。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `bridge-diagnostics`：扩展可核实的通知来源和诊断。

## Impact

涉及 src 下的会话历史、回传、模型上下文协议（Model Context Protocol, MCP）工具、插件进程、panel.tsx、说明、构建产物和测试。检索主规格和归档中的自动化、委派、私人输入、回执和群重建，沿用原会话隔离、可信委派和未知回执保护。未改变原输入凭证校验。
External-Skill: exempt。核对清单、README、skills 和 .agents/skills，未分发对外技能。
README-Glossary: verified。现有术语表已核对，无新增私域术语。
