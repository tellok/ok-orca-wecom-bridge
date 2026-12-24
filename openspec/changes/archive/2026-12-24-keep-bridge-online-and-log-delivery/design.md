## Context

Orca 1.4.316 的工作进程（Worker）日志只有宿主回收记录，原代码丢弃底层日志。根据 [Orca 清单说明](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md) 和目标机生成类型，main 配合 statusBarItems 在启用期间常驻。原插件仅有面板和事件，外部消息不能拉起已回收的进程。

## Goals / Non-Goals

让连接在空闲时可用，区分输入和回传故障。保留 --now、去重、权限和回执策略，不补造未推送的消息，不接管其他插件。

## Decisions

使用独立状态栏项和 statusBar.update，避免定时模拟用户操作。通过面板及自有存储配置日志等级（Log Level），复用 orca.log(message)，不新增文件或权限。诊断范围包括连接状态、过滤、输入、媒体、历史与发件箱。仅使用受控字段，按随机任务标记的摘要关联，避免转储原始异常及底层协议。

## Risks / Trade-offs

常驻增加少量资源占用。宿主仅保留近期日志，详细等级可能挤掉旧记录。回退版本会恢复空闲回收。keep-bridge-online-and-log-delivery 发布后，在目标电脑升级并授权后验收超过空闲期、真实群内连续提及和回传；不作为归档前条件。
