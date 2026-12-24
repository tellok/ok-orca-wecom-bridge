## Context

下午归档会话与 [企微官方解析器](https://github.com/WecomTeam/wecom-openclaw-plugin/blob/main/src/message-parser.ts) 均表明直接和引用视频各有 url、aeskey。[社区插件](https://github.com/sunnoy/openclaw-plugin-wecom/blob/main/wecom/callback-media.js) 将视频作为文件处理。二者均不能证明本次回调带了地址。

## Goals / Non-Goals

定位首个失败步骤，不推测原始回调，不放宽来源限制，不回传诊断到群。

## Decisions

按输入摘要和附件序号聚合状态，在现有事件上输出固定分类、布尔值和计数。域名（Domain Name）仅输出匹配的预设后缀和主机摘要。下载与预览分开记录，原件保存后抽帧失败仍可用。

## Risks / Trade-offs

摘要不能还原未知域名。详细记录增加日志量，沿用现有等级控制，回退版本可移除新增字段。
