# 插件显示名规格

## Purpose

让用户在安装、查看已安装插件、打开侧栏以及根据企业微信提示查找面板时，能够凭相同的英文名称识别插件，并在升级时继续使用原有绑定。

## 术语表（Glossary）

| 中文术语 | 英文术语（English Term） | 缩写 | 定义与使用边界 |
| --- | --- | --- | --- |
| 企微会话桥 | Orca WeCom Bridge | — | 本项目连接企微机器人与本机 Orca Bot 的插件，界面只用英文名。 |

## Requirements

### Requirement: 插件统一使用英文显示名

插件（Plugin）MUST 在清单及面板指引中统一使用 Orca WeCom Bridge，保留现有身份和中文操作文案。

#### Scenario: 查看插件与面板

- **WHEN** Orca 读取插件名称和侧栏面板标题
- **THEN** 两者均为 `Orca WeCom Bridge`，不附加中文名，功能描述仍使用中文

#### Scenario: 提示用户检查面板

- **WHEN** 插件无法确认输入并提示用户检查面板
- **THEN** 中文提示以 `Orca WeCom Bridge` 指明面板

#### Scenario: 更新原有安装

- **WHEN** 用户将原安装更新到改名版本
- **THEN** 插件标识仍为 `tellok.wecom-bridge`，面板标识仍为 `wecom-bridge`，权限不变，改名不清除绑定
