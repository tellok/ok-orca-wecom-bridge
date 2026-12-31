# Orca WeCom Bridge

把一个企业微信智能机器人连接到一个本机 Orca Bot。每个群共享一个独立会话，每位私聊用户独享一个会话。插件只收发消息。Orca 和模型负责拆分、调度、汇总和决定交付时机。

## 从 GitHub 安装

在 Orca 所在的 Mac 上运行以下命令。

```sh
orca plugin install tellok/ok-orca-wecom-bridge
```

首次安装会显示权限和指纹。确认仓库、提交和权限后执行 Orca 打印的完整批准命令。进入设置中的 Plugins 确认已启用，打开侧栏「Orca WeCom Bridge」，按下方第 4 步连接。代码更新后可用 `orca plugin update tellok.wecom-bridge` 检查更新。

## 从源码构建或安装本地包

适配 macOS、Orca 1.4.316、本机 Codex Bot 和系统 SQLite。需要可用的企业微信智能机器人长连接权限。安装现成插件包时直接从第 3 步开始。

1. 在仓库根目录使用 Node 24.11.0、pnpm 9.15.9、Git ≥ 2.33，确保 orca 命令可用。
2. 运行以下命令。预期测试通过、面板渲染成功，生成 dist 文件夹。

```sh
pnpm install --frozen-lockfile
TOOLCHAIN_STRICT=1 pnpm check
```

3. 在构建目录上一级运行 `orca plugin install ./dist`。若使用压缩包，请先解压。核对 Orca 列出的本机代码执行、插件设置、存储及密钥权限，按提示使用当前指纹批准。首次启动或重启后打开侧栏「Orca WeCom Bridge」，刷新状态与 Bot 列表。
4. 选择已有 Orca Bot。点击「获取企微创建二维码」，用手机企业微信扫描并确认，再点「完成绑定」。也可手填已有 Bot ID 和 Secret。先停用其他插件对同一企微凭证的连接。当前只保存一组绑定，绑定会替换原连接。机器人名称在企微端设置，插件不预填。
5. 刷新确认在线。企微端开启多人使用并把机器人加入群聊。群内 @ 机器人提问，或直接私聊。测试可先问「记住项目代号青山」，再由同群其他成员问「代号是什么」，另一个群应无法获得此群上下文。不要用真实秘密测试。
6. 停止时点击「断开并清除凭证」。此操作保留会话映射、Orca 历史和本地图片。避免在运行任务时切换绑定。

## 连接状态与排查

启用插件后，Orca 桌面端通过[状态栏项](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md#statusbaritemcontribution)保持工作进程运行。无需保持面板打开。查看 **WeCom Bridge** 自己的状态，其他插件的状态不能代表此连接。退出 Orca、禁用插件、电脑休眠或网络异常仍可能中断接收。若显示连接冲突，先停止使用同一凭证的其他连接，再重新绑定。本插件不争抢连接，也无法补取企微未投递的群历史。

在 Orca 的 **Settings → Plugins → Orca WeCom Bridge → 诊断日志等级** 中选择。设置由 Orca 保存，变更后立即对本机插件的所有 Bot 和会话生效，重启后沿用。侧栏不再提供此选项。升级时如提示新增 `settings:own` 权限，请核对后授权。首次启动会将旧等级迁移到原生设置，已有的原生选择优先。降级到旧版需在侧栏重新设置。

默认 `info` 记录连接、输入、提交和回传，`debug` 增加过滤、排队耗时、媒体处理与历史匹配。按 `debug`、`info`、`warn`、`error` 依次提高最低等级，`off` 只关闭本插件诊断。复现后建议调回 `info`。在运行 Orca 的电脑上查看近期日志：

```sh
orca plugin logs tellok.wecom-bridge --json
```

出现 `sdk.ack.timeout` 时，记录该条未知消息。插件合并同时发生的检查，最多发两次心跳，每次等 3 秒。收到匹配回执会记录 `sdk.probe.responsive` 并保留连接。连续无响应记录 `sdk.probe.stale`，交由企微 SDK 重连。主动断开或凭证冲突会取消检查。查看 `sdk.closed` 的关闭码和 `connection.online` 判断恢复情况。详细等级可按 `request` 摘要看 `sdk.heartbeat` 和 `sdk.ack` 耗时，`sdk.ack.late` 表示近期迟到回执，仍需人工核实。关闭诊断不会停用探测。

Orca 外层条目提供时间及宿主等级。插件写入的消息中另有 `level` 和 `event`。按 `trace` 关联一次输入，按 `room` 区分会话，按 `message` 识别重复回调。这些值均为短摘要。诊断不记录正文、凭证、原始标识、媒体地址、文件路径或完整异常；宿主自身日志独立，分享前仍请检查。

1. 先查 `connection.online`、`connection.lost`、`connection.reconnecting`、`connection.conflict`。旧版出现 `worker reaped after idle period` 表示进程被宿主回收。
2. 找 `input.received`。没有记录时，检查等级、日志保留范围及连接状态。群里请将 @机器人 和问题放在同一条消息，需要分析视频时引用视频并在该条消息中 @机器人 提问。单发 @ 无法保证其后的独立消息也被推送。
3. 查 `input.duplicate`、`media.failed`、`media.full` 和 `input.failed.*`。有 `agent.send_now` 表示尝试即时提交，`agent.submitted` 中的 `receipt` 表示是否拿到请求标识，不能单凭此判断模型已经采纳插话。
4. 查看 `history.matched`、`call.accepted`、`call.rejected`、`call.duplicate`、`notify.explicit` 与 `outbox.sent`。`room.ambiguous` 表示绑定不唯一或不匹配。`relay.read_failed` 表示读取或存储失败。`outbox.failed` 和 `outbox.unknown` 分别表示发送失败和回执未知，均不补发。

### 定位图片或视频读取失败

开启 `debug` 后按 `trace` 和附件序号 `item` 查找同一附件，`quoted=true` 表示引用。诊断仅覆盖实际收到的图片和视频项。

- `media.start` 的 `hasImage` 或 `hasVideo`、`hasUrl`、`hasKey` 表示附件字段、地址和密钥是否存在。
- `media.failed` 的 `stage` 区分缺图片字段（`missing_image`）、缺视频字段（`missing_video`）、缺地址（`missing_url`）、地址无效（`invalid_url`）、域名拒绝（`blocked_domain`）、协议或凭据等不合规（`unsafe_url`）。`host` 为主机名摘要，`domain` 仅显示匹配的预设后缀，`allowed` 仅表示域名匹配。额外来源以 `publicCdn=true` 标记，`dns` 表示解析失败，`blocked_address` 表示地址检查未通过。
- 下载阶段包括 `network`、`http` 和 `body`。查看超时标记 `timeout`、响应码 `status` 和已读取字节数 `received`。后续失败可定位到 `decrypt`（解密）、`container`（格式识别）或 `store`（保存）。超限和缓存不足分别查 `media.large`、`media.full`。
- `media.saved` 表示原件已保存，`decrypted=false` 表示无密钥而跳过解密，`container` 为识别格式。`media.preview` 的 `frames` 表示可用帧数，`stage` 区分工具缺失、探测失败、流无效、抽帧失败、帧数据异常、写入失败和完成（依次为 `tools_missing`、`ffprobe`、`invalid_stream`、`ffmpeg`、`frames_invalid`、`frame_write`、`ready`）。

## 视频与引用

在群内引用一条文字、图片或视频消息并 @ 机器人，或在私聊中直接发送视频。插件将当前问题和引用内容分开标注，交给同一个 Orca 会话。仅能读取企微实际推送的内容，无法凭消息占位符或群历史找回附件。[企业微信官方插件的引用解析](https://github.com/WecomTeam/wecom-openclaw-plugin/blob/main/src/message-parser.ts) 同样使用 quote.video。

- 仅当企微图片或视频字段带有符合 32 字节密钥格式的 aeskey 时，才允许预设域名外的 HTTPS 下载。信任企微提供的媒体地址，密钥格式不证明域名归属，公网服务器可见出口 IP。仅用默认端口，检查全部 IPv4 结果并固定一个公网地址，不跟随跳转。纯 IPv6 或解析到内网的环境可能失败。正文链接不适用。
- 直接视频和引用视频分别下载，使用各自的 aeskey 通过企业微信 SDK 解密。插件限制单个视频 100 MiB、下载超时 90 秒。支持常见 MP4、MOV、AVI、WebM 容器，实际播放和分析还取决于编码与本机工具。链接缺失、超时或格式不支持时保留原问题，并提示模型说明缺失情况。
- 原视频和图片保存在本机每次输入独立的 `~/.orca/wecom-bridge/<随机标识>/` 目录。若本机已安装 FFmpeg 和 FFprobe，插件尝试在本地提取最多 6 张按时间排序的画面供模型参考。预览不包含声音，抽帧失败仍保留原件。视频理解需要 Bot 具备本机文件访问和相应的媒体分析能力。
- 本功能仅接收视频，不主动回发视频。输入与待发送成品目录分离。附件和预览按下述缓存策略管理。

图片和文件仅由主代理调用工具交付，插件不会扫描目录或自行判断是否完工。

## 媒体缓存与 LRU

在侧栏点击「刷新状态与 Bot 列表」查看用量和保护中的文件大小。缓存默认上限 1024 MiB，可输入 1 至 102400 的整数后点击「应用缓存上限」。设置跨重启保留。调低上限会立即清理，重要成品请先另存。

- 统计本机各群、私聊和绑定产生的图片、视频、预览帧以及 out 中受支持的成品文件的逻辑字节数。不会清除 Orca 会话、密钥、MCP 程序、未知文件或符号链接目标。
- 同一请求的媒体作为一组。按接收完成时间和文件系统记录的最近访问、修改时间取最新值，优先淘汰最久未使用的组。系统不更新访问时间时，外部读取可能不会刷新排序。
- 启动、写入前、接收完成、修改上限及每分钟检查。仅接收期间保护输入文件，之后可被淘汰。工具暂存目录 notify 独立于输入缓存，需自行清理。

## 工作方式和边界

- 会话隔离使用本机 Bot、企微机器人、会话类型及完整群 ID 或用户 ID。启动时、创建新会话后及在线期间约每 15 分钟，插件使用当前机器人凭据异步读取企微最近会话，按类型和完整 ID 匹配，在原会话显示「企业微信-私聊-姓名(账号)」或「企业微信-群聊-群名」。这里只能获取企微显示名称。插件会把最新有效名称缓存在本机绑定中，保留面板备注和直接在 Orca 中设置的标题。最近列表有限，缺失时沿用缓存，首次无法取名时用回调名称或私聊 ID 末八位、群 ID 末六位区分。无需安装企微 CLI。查询失败不影响收发，约一分钟后重试。诊断事件 `names.loaded`、`names.updated`、`names.manual`、`names.unavailable`、`names.lookup_failed` 分别表示查询成功、标题更新、保留备注、原会话不可用和查询失败。原会话被关闭时请恢复它，不会退回 Home。
- 手动删除群会话后，下次群内 @ 机器人时，插件核对完整列表、本机删除记录和存活记录。确认删除后沿用群名新建会话，保留消息去重，隔离旧任务和待发消息，不迁移历史或定时任务。仅关闭、查询失败、历史不可用或缺少删除记录不会重建。日志中 `session.deleted_confirmed` 和 `session.recreated` 表示确认删除和保存新绑定，`session.missing_unconfirmed` 或 `session.deletion_check_failed` 表示证据不足或检查失败。出现 `session.recreate_uncertain` 请先人工核对创建结果，插件会暂停该群自动创建以防重复。群角色权限由企微控制，插件不加成员白名单，处理企微推送的群消息，无法浏览未推送的全群历史。
- 用 `orca agent send --now` 即时转交输入。仅关联宿主回执中的会话和操作编号，不用正文猜测归属。按群串行消费消息，各群独立。
- 企微发起的业务确认由主代理用 wecom_send_text 在原私聊或群聊提问，包括委派后的续轮。私聊直接回复，群聊由原发件人 @ 机器人并说明事项。插件提示代理核对发件人与事项，再继续处理。该规则不拦截宿主命令，不自动转发 Orca 的提问或代替本机安全审批。
- 每次群 @（含同轮追加）都提示主代理先用 wecom_send_progress 发送第一句公开计划原文，再执行或委派。能直接回答时仅发一次答案。不会自动摘录会话文字。
- 收到群提及约三秒仍未查到对应进度或文字答复时，插件向原群发一条随机等待提示。原有 200 条文案按群轮换，重启延续，不补发。这里只确认收到，不代表任务完成。工具记录落库延迟可能导致多一条等待语。私聊、手动输入和定时任务不触发。日志查看 wait.armed、wait.answered、wait.sent、wait.cancelled、wait.inactive、wait.duplicate、wait.check_failed 和 wait.send_failed。
- 订阅 `agent.status.changed` 并每 3 秒只读检查主会话的四类 MCP 调用。普通文字、定时系统事件、内部标记、失败提示一律不自动发出。输入失败请查看面板或诊断日志。
- 维护最近 1000 条输入的防重记录。出站按会话与宿主调用标识持久化消费后发送。崩溃或网络异常可能造成漏发，不补发或重试。
- 支持直接、混合及引用图片。下载限时 90 秒，单张最多 10 MiB。输入附件按来源与企微消息标识摘要隔离。共享本机工作区没有操作系统级隔离，请使用最小权限 Bot。

- 凭证存放于 Orca 加密存储。会话 ID、路由和发送进度使用插件普通存储。扫码创建使用企微网页端 qc 接口，接口变更时可改为手动绑定。

### 升级到 3.0

空闲时同步更新插件和 MCP 工具，刷新原 Bot 工具。升级保留群绑定、历史和已保存的定时偏好。等待提示之外，业务消息需要调用工具。插件不解析业务正文或特殊关键字，显式发送的文本会按原意交付。

## 主动发送工具（必需）

绑定后在侧栏点击「为当前 Bot 配置或更新 MCP 工具」。需要 Orca 能运行 Node 22 或以上。按钮复制随包构建的 `mcp.mjs` 和版本清单 `orca-plugin.json` 至 `~/.orca/wecom-bridge/` 并向绑定的 Bot 注册本机 stdio 服务 wecom-bridge。升级后再次点击，必要时重启该工具。若旧版提示握手失败并报缺少 orca-plugin.json，请安装修复版后重新配置工具。撤销时在 Bot 工具设置中移除 wecom-bridge。断开企微绑定会关闭本地通道，保留工具配置。工具未注册时无法向企微发送。

使用官方 MCP SDK 的 initialize 握手协商版本（支持 2025-11-25）。本机子进程通过当前用户私有目录下的 Unix 套接字向插件提交，无 HTTP 监听。工具注册和字段约束见 src/mcp.mjs。不能指定收件人。与同一用户下的其他本机进程共享信任边界。

| 工具                | 参数 | 用途                                                                      |
| ------------------- | ------------------ | ------------------------------------------------------------------------- |
| wecom_send_progress | text               | 主动交付进度                                                              |
| wecom_send_text     | text               | 单独发送公开文字                                                          |
| wecom_send_image    | name               | 当前会话工具目录内的 PNG/JPEG 文件名                                         |
| wecom_send_file     | name               | 当前会话工具目录内的 PDF、TXT、MD、CSV、DOCX、XLSX、PPTX、ZIP 或 JSON 文件名 |

单条工具文本最多 12000 个 UTF-16 码元。一次调用只发送一次。独立调用即使同文或同文件名也会分别投递。

### 定时交付说明

每次收到企微输入时，插件附带与工具描述共用的交付说明。连接认证后、保存设置时以及在线期间每分钟，插件通过本机 Orca CLI 检查同一 Bot 下指定到唯一绑定群会话的定时任务。跳过新会话、私聊、Home、其他 Bot 和纯事件任务。不修改 Bot 角色文件。新任务第一次执行可能早于首次同步。

在原业务提示末尾追加带校验的托管段。请在段外编辑业务提示。写入前重读，写入后校验。检测到冲突时跳过并记录脱敏日志。CLI 不提供原子条件写入，避免在同步瞬间并发编辑。命令行会包含任务提示，请勿在提示中存放密钥。只修改提示，不调整周期、运行位置或启用状态。

新群默认同步。侧栏可关闭同步、调整开始、公开进度、结果和无变化简报偏好。这些是模型指引，不会触发插件自动发送，也不构成工具权限。关闭同步、解绑、任务移出原群会话时移除本插件可核验的托管段。卸载前请先断开绑定。无法访问、改属其他 Bot 或托管段损坏时请核对原任务。

诊断事件包括 schedule.synced、schedule.removed、schedule.changed、schedule.conflict_or_failed 和 schedule.scan_failed。工具投递查看 notify.explicit、outbox.sent、outbox.failed 和 outbox.unknown。

### 主动通知当前会话绑定群

即使没有新群消息，也可明确要求 Bot 调用上面的四个工具。工具只接受正文或文件名，不接受令牌、群号、路径或会话参数。工具附件先放入 `~/.orca/wecom-bridge/notify/<当前 Orca 会话 UUID>/out/`，单件最多 10 MiB。并发任务使用不同文件名，提交后不要覆盖。

工具只返回 pending 和本机受理时间 acceptedAt。受理时尚无宿主调用标识。插件读取 Orca 可见主会话记录，核对服务器、工具、参数、回执时间和唯一原会话绑定，用 `body.callId` 在会话内去重。缺少标识或来源不明则不发送。pending 不保证送达。手动输入的普通回复不自动回传，显式调用仍可发送。

## 开发与验证

| 根目录命令                     | 用途                                                                   |
| ------------------------------ | ---------------------------------------------------------------------- |
| `pnpm toolchain:check`         | 校验开发工具。TOOLCHAIN_STRICT 未设或为 0 时版本不符仅提示，1 时失败   |
| `pnpm test`                    | 运行 test 下的隔离和回传测试                                           |
| `pnpm build`                   | 从 src 生成根目录 worker.mjs 和 mcp.mjs，并将其与面板、清单复制到 dist |
| `pnpm check`                   | 测试、构建和 Orca 插件校验                                             |
| `pnpm exec prettier --check .` | 检查手写文件格式                                                       |

src/session.mjs 管理会话，journal.mjs 隔离数据库兼容逻辑，delivery.mjs 负责投递，media.mjs 处理附件，worker.mjs 管理扫码和连接。运行时可选 ORCA_CLI_COMMAND 指向可信本机 CLI，默认使用 /Applications/Orca.app 内置程序。测试使用模拟企微传输，不能代替真机扫码、多人同时 @、主动消息限额与图片收发验收。

## 术语表（Glossary）

| 中文术语   | 英文术语（English Term） | 缩写 | 定义与使用边界                                  |
| ---------- | ------------------------ | ---- | ----------------------------------------------- |
| 企微会话桥 | Orca WeCom Bridge        | —    | 本插件，负责将一个企微机器人连接到本机 Orca Bot |

## 许可证与社区市场

项目采用 [MIT 许可证](LICENSE)。打包的第三方代码遵循各自的[许可声明](THIRD_PARTY_NOTICES.txt)。

仓库使用 GitHub 主题 `orca-plugin`。按照 [Orca 收录说明](https://onorca.dev/plugins/add/)，每次发布前运行 `pnpm check`，核对依赖声明并提交生成的 worker.mjs 和 mcp.mjs。在干净检出中运行 `orca plugin check .` 和 `orca plugin release-entry .`，再推送与清单版本一致的新标签 `vX.Y.Z`。已收录的版本标签不得移动。

## 版本管理和发布

1. 用户可感知的改动随代码提交变更集。运行 `pnpm changeset`，选择 `ok-orca-wecom-bridge` 和版本增量，写一行中文说明。用 `pnpm version:plan` 查看计划。无需手改版本或打标签。
2. 推送到 main 后，**Version PR** 检测待处理的变更集。没有变更时跳过。存在变更时，使用固定的 Changesets CLI 在 `release/version-update` 创建或更新唯一的版本 PR，同时更新包和 Orca 清单、CHANGELOG 及来源记录。MCP 从清单读取版本。锁文件只在依赖变化时更新。
3. 检查版本 PR 的说明和版本号，等待 **Check PR** 重算并核对合并结果。若 main 前进，等待版本 PR 刷新后再合并。请勿直接向版本分支提交。
4. 合并版本 PR 后，**Plugin release** 核对原始合并提交、PR 和变更集，重建版本树，执行构建及全部测试，检查仓库内置文件与构建一致。随后创建 `vX.Y.Z` 标签和 [GitHub Release](https://github.com/tellok/ok-orca-wecom-bridge/releases)，提供 `ok-orca-wecom-bridge_X.Y.Z.zip` 和同名 `.sha256`。在下载目录运行 `shasum -a 256 -c ok-orca-wecom-bridge_X.Y.Z.zip.sha256`，将 X.Y.Z 换成真实版本，验证后解压并在 Orca 安装。只发布稳定版插件，不发 npm。

仓库维护者须在 Actions Secrets 中设置仅授权本仓库的 `VERSION_PR_TOKEN`，赋予 Contents 和 Pull requests 读写权限。凭据缺失或轮换后，在 main 上重新运行 Version PR。正式发布使用独立的内置令牌，构建任务只读。普通提交不会触发正式交付。

若已合并版本未成功发布，在 Actions → Plugin release → Run workflow 选择 main，填写原版本 PR 编号和原始合并提交的完整 SHA。补发会重验来源和下载字节，不移动冲突标签，不覆盖内容不同的附件，也不将较旧版本设为 Latest。若版本树不符，请先查明合并时的额外改动，勿手动伪造来源记录。
