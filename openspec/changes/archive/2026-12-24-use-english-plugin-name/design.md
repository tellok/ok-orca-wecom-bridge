## Context

插件清单（Plugin Manifest）分别提供 name 和 contributes.panels[].title。输入确认失败时，src/delivery.mjs 还会单独发送面板名称。

## Goals / Non-Goals

用户在各入口看到 Orca WeCom Bridge。保留中文说明及操作文案，不更改企业微信会话命名或其他插件。

## Decisions

直接修改清单的两个展示字段，并将提示中的面板名同步为英文。用构建脚本重新生成 worker.mjs，避免源码和直接安装包不一致。沿用原标识，避免产生第二个安装项。只在 README 术语表保留中文对应词。

## Risks / Trade-offs

提示与清单独立维护，需测试核对。旧版安装仍显示旧名。use-english-plugin-name 正式发布后再验证从旧版更新时已安装列表和侧栏均显示英文、原绑定仍在，此项不阻塞归档。
