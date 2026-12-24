## Context

现有域名列表未覆盖实际企微引用视频。参考本机 congqiu.wecom-bot 对目标地址的检查。

## Goals / Non-Goals

恢复直接及引用加密视频下载，不解析正文链接，不更改图片与旧域名路径。

## Decisions

仅对结构化视频带标准 32 字节密钥的额外来源启用安全超文本传输协议（Hypertext Transfer Protocol Secure, HTTPS）下载。仅允许默认端口、无凭据域名。通过域名系统（Domain Name System, DNS）查询全部第四版互联网协议（Internet Protocol version 4, IPv4）地址，排除特殊网段及混合结果。仅连接已检查地址，保留原域名证书校验，禁止跳转和连接复用。共用限时、体积、解密、容器、预览与诊断逻辑。

## Risks / Trade-offs

信任企微生成媒体字段，密钥格式不能证明域名归属。额外公网主机可见客户端出口地址，纯 IPv6 或内网代理环境可能无法下载。回退旧版本恢复固定列表。真实回调需升级后重新触发。
