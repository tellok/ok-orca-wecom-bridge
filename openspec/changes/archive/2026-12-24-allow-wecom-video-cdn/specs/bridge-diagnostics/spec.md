## ADDED Requirements

### Requirement: 加密视频的额外公网来源

插件 MUST 仅对企微直接或引用视频中携带格式有效密钥的额外来源执行受限下载。

#### Scenario: 额外来源可用
- **WHEN** 视频使用预设域名外无凭据的默认端口安全超文本传输协议（Hypertext Transfer Protocol Secure, HTTPS）域名且全部第四版互联网协议（Internet Protocol version 4, IPv4）解析结果为公网地址
- **THEN** 仅连接已检查地址，验证原域名证书，不跟随跳转，沿用 90 秒和 100 MiB 限制、解密及预览流程，脱敏记录额外路径

#### Scenario: 来源不安全
- **WHEN** 额外来源缺少有效格式密钥、使用地址字面量或解析失败、包含非公网地址
- **THEN** 不连接该来源，按阶段记录失败并保留问题，不扩大图片或正文链接的下载范围
