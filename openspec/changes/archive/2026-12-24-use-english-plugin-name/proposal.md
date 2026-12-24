## Why

Orca 的已安装列表和侧栏都读取插件清单（Plugin Manifest）中的中文名。用户希望统一使用 README 已有英文名 Orca WeCom Bridge，便于识别插件。

## What Changes

- 插件卡片、面板标题、异常提示中的面板指引及 README 使用 Orca WeCom Bridge。
- 保留中文描述、按钮、会话标题格式及原有插件身份和权限。

## Capabilities

### New Capabilities

- `plugin-display-name` 规定插件的英文显示名及其使用范围。

### Modified Capabilities

无。

## Impact

OpenSpec: required。修改 orca-plugin.json、src/delivery.mjs、生成的 worker.mjs、README.md，涉及可见名称及提示。增加 tests/ 下的回归验证及补丁级变更集（Patch Changeset）。不改变部署或存储。

按插件命名、面板标题、企微会话桥、Orca WeCom Bridge、wecom-bridge、name、title 及上述路径检查主规格、活跃和归档变更。项目此前没有 OpenSpec 目录或历史，未命中相关需求、场景或变更。v0.2.0 与当前清单均使用中文名，README 已约定英文名及更新标识 tellok.wecom-bridge。

External-Skill: exempt。无 skills/ 或 .agents/skills/，README、package.json、scripts/build.mjs 和发布配置未分发消费方技能，无误置或需同步的入口。

README-Glossary: verified。核对 README 术语表与清单，企微会话桥（Orca WeCom Bridge）仍指同一插件。中文术语仅保留在术语表作对应说明，不用作展示名。私域术语及映射不变。
