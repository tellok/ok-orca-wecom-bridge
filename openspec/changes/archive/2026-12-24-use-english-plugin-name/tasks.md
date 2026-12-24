## 1. 统一显示名称

- [x] 1.1 将插件清单（Plugin Manifest）名称和面板标题改为 Orca WeCom Bridge，同步 src/delivery.mjs 中文提示中的面板名。
- [x] 1.2 同步 README 标题与安装指引，核对术语表，添加补丁级变更集（Patch Changeset）。

## 2. 验证发布前产物

- [x] 2.1 在 tests/ 验证名称、标题、标识及异常提示，对比原清单权限并确认绑定逻辑未变。
- [x] 2.2 运行 TOOLCHAIN_STRICT=1 pnpm check 重建并验证插件，核对根目录与 dist 中的名称及生成文件。
- [x] 2.3 运行 pnpm version:plan 和 openspec validate use-english-plugin-name --strict，核对文档、规格、测试与最终差异。
