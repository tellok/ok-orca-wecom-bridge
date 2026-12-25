# Orca WeCom Bridge

把一个企业微信智能机器人连接到一个本机 Orca Bot。每个群共享一个独立会话，每位私聊用户独享一个会话。新输入立即插入当前任务，主代理的进度与答案以独立消息发回来源会话。支持接收视频，以及引用文字、图片、视频和混合消息。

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

出现 `sdk.ack.timeout` 时，只暂停当条未知消息。插件合并同时发生的检查，最多发两次心跳，每次等 3 秒。收到匹配回执会记录 `sdk.probe.responsive` 并保留连接。连续无响应记录 `sdk.probe.stale`，交由企微 SDK 重连。主动断开或凭证冲突会取消检查。查看 `sdk.closed` 的关闭码和 `connection.online` 判断恢复情况。详细等级可按 `request` 摘要看 `sdk.heartbeat` 和 `sdk.ack` 耗时，`sdk.ack.late` 表示近期迟到回执，仍需人工核实。关闭诊断不会停用探测。

Orca 外层条目提供时间及宿主等级。插件写入的消息中另有 `level` 和 `event`。按 `trace` 关联一次输入，按 `room` 区分会话，按 `message` 识别重复回调。这些值均为短摘要。诊断不记录正文、凭证、原始标识、媒体地址、文件路径或完整异常；宿主自身日志独立，分享前仍请检查。

1. 先查 `connection.online`、`connection.lost`、`connection.reconnecting`、`connection.conflict`。旧版出现 `worker reaped after idle period` 表示进程被宿主回收。
2. 找 `input.received`。没有记录时，检查等级、日志保留范围及连接状态。群里请将 @机器人 和问题放在同一条消息，需要分析视频时引用视频并在该条消息中 @机器人 提问。单发 @ 无法保证其后的独立消息也被推送。
3. 查 `input.duplicate`、`media.failed`、`media.full` 和 `input.failed.*`。有 `agent.send_now` 表示尝试即时提交，`agent.submitted` 中的 `receipt` 表示是否拿到请求标识，不能单凭此判断模型已经采纳插话。
4. `history.fallback.*` 表示切换到本机只读历史，`history.matched` 给出匹配数量。`outbox.sent` 表示发送成功，`delivery.retry` 表示退避重试，`outbox.unknown` 需要先到企微核实是否收到，再在面板处理。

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

自动收集成品时，目录不存在（`attachments.missing`）按没有自动附件处理。目录扫描或文件校验失败（`attachments.scan_failed`、`attachments.check_failed`）时先交付文字和可用附件，再重试异常项。不会自动重发已确认的文字。

## 媒体缓存与 LRU

在侧栏点击「刷新状态与 Bot 列表」查看用量和保护中的文件大小。缓存默认上限 1024 MiB，可输入 1 至 102400 的整数后点击「应用缓存上限」。设置跨重启保留。调低上限会立即清理，重要成品请先另存。

- 统计本机各群、私聊和绑定产生的图片、视频、预览帧以及 out 中受支持的成品文件的逻辑字节数。不会清除 Orca 会话、密钥、MCP 程序、未知文件或符号链接目标。
- 同一请求的媒体作为一组。按任务结束时间和文件系统记录的最近访问、修改时间取最新值，优先淘汰最久未使用的组。系统不更新访问时间时，外部读取可能不会刷新排序。
- 启动、写入前、任务结束、修改上限及每分钟检查。输入与预览写入串行检查容量，不能容纳时跳过附件或预览，保留文字。运行中、待发送和回执未确认的请求不参与淘汰。调低限额或 Bot 直接写入 out 可暂时超限，保护解除后继续清理。该上限不限制下载内存、插件存储及整个工作区的磁盘占用。

## 工作方式和边界

- 会话隔离使用本机 Bot、企微机器人、会话类型及完整群 ID 或用户 ID。群会话和面板统一显示「企业微信-群名-群 ID 末六位」。重新连接时自动更新已有群会话的旧后缀，保留手动群名和历史。私聊仍使用用户 ID 前八位。回调缺少群名时先显示「群聊」，收到首条消息后刷新面板可补录群名。私聊默认显示「私聊」。原会话被关闭时请恢复它，不会退回 Home。
- 手动删除群会话后，下次群内 @ 机器人时，插件核对完整列表、本机删除记录和存活记录。确认删除后沿用群名新建会话，保留消息去重，隔离旧任务和待发消息，不迁移历史或定时任务。仅关闭、查询失败、历史不可用或缺少删除记录不会重建。日志中 `session.deleted_confirmed` 和 `session.recreated` 表示确认删除和保存新绑定，`session.missing_unconfirmed` 或 `session.deletion_check_failed` 表示证据不足或检查失败。出现 `session.recreate_uncertain` 请先人工核对创建结果，插件会暂停该群自动创建以防重复。群角色权限由企微控制，插件不加成员白名单，处理企微推送的群消息，无法浏览未推送的全群历史。
- 同一来源只串行处理输入准备与接收确认，不等待 AI 完成。用 `orca agent send --now` 在忙时插入、空闲时启动。允许复杂任务使用子代理，实际能力由 Bot 和模型权限决定。识别到同轮本机插话后停止该轮自动转发。此前已发出的消息不会撤回，请避免在群会话中混入私人内容。
- 每条请求约 3 秒仍未输出时，单独发送一次随机提示。每个会话独立洗牌，200 句一轮，换轮首尾不重复。插件存储只记录文案编号与剩余顺序，重启后接续。提示发送失败也占用一次抽取，不影响正文。调试日志中 `progress.sent` 记录提示编号，`storage.room_failed` 表示任务存储写入失败。使用官方 [Node SDK](https://github.com/WecomTeam/aibot-node-sdk) 主动发送 Markdown 与图片，受企微主动消息额度、时效和权限约束。无流式覆盖、排队卡片或等待式追问。主代理出现下一条记录或本轮完成后再发送文本。工具、推理和子代理记录不回传。
- 新权限 `agent:read` 订阅 `agent.status.changed`。只唤醒本插件有待办的对应会话。在线时每 6 秒核对一次活跃任务，防止事件遗漏。先用 `agent wait` 校验请求回执和 `agent read` 定位输入及正文。等待超时后继续跟踪。并发插入、共享轮次、记录截断、归属不明或 CLI 不可用时切换到 SQLite，按随机输入标识匹配完整轮次。命令行可能省略委派记录，因此结束任务前也会通过 SQLite 只读复核。只读适配器检查 journal_items 必需字段，表结构不兼容时保留任务并提示重试。此时仍可交付已入箱的内容，但无法保证补回所有普通文本。
- 主代理委派任务后，插件保留原输入和附件，期间可继续追问。通过 `orchestration send --to dispatch:…` 追加委派或追问时，插件根据工具回执只读查询本机 `orchestration.db`，核对创建会话、消息发送方、目标和时间。同一委派只关联一次结论。同轮追加输入按父轮次和输入标记分段，向同一委派追加时保留两条输入的交付凭证，独立委派分别结束。详细日志可查看 `input.inline` 和 `delegation.inline_retained`。缺少可核验回执时无法保证跟踪。同一绑定重启后会重新核对委派编号和子代理身份。对带消息编号的子代理通知，插件从本机调度库核验来源、收件箱、发送地址和子会话，支持已核实的委派地址。进度、提问及升级请求触发的新轮次继续等待，只有完成通知才结束对应委派。只回传主代理公开进度及结论，每条输出按原投递标识去重。开启 `debug` 后按 `trace` 查看 `delegation.waiting`（仍有委派）、`delegation.progress`（已关联中途汇报）和 `delegation.matched`（已关联完成轮次）。若通知缺失或来源无法核实，任务可能持续等待。旧版已清理的任务不会自动补发。
- 每个会话保留最近 1000 个输入摘要。发件箱将正文、附件引用与摘要、投递标识、时间和尝试次数写入 Orca 插件普通存储。成功后移除正文，附件在发送前重新核对摘要。明确失败时以 1 至 60 秒退避重试。同一绑定重启后先恢复发件箱。网络回执超时或发送中崩溃可能已经送达，仅暂停该条消息，后续进度、答复和附件继续发送。升级后旧版暂停的队首仍待核实，其余积压自动恢复。降级前先处理全部未知项。独立的 `Viewed image` 占位文字不转发。刷新面板，按会话、类型、时间和短标识逐条核实，选择「已收到」或「确认未收到」。普通重试按钮不会解除暂停。若输入本身未获确认，先检查 Orca。连接冲突时先停止重复连接。
- 支持直接、混合及引用图片。与视频共用下载和 SDK 解密流程，下载限时 90 秒，单张最多 10 MiB，向有本机文件读取能力的模型提供路径。每次请求在 `~/.orca/wecom-bridge/<随机标识>/` 隔离输入和 out 成品，完成后自动发送 out 内普通 PNG/JPEG 文件，单张最多 10 MiB。系统会校验路径与链接，但共享的本机 Bot 工作区没有操作系统级隔离。请用最小权限 Bot，避免接入个人密钥、跨群敏感资料或不受信任的群。
- 凭证存放于 Orca 加密存储。会话 ID、路由和发送进度使用插件普通存储。扫码创建使用企微网页端 qc 接口，接口变更时可改为手动绑定。

### 文字补发

明确发送失败、读取故障恢复或在面板确认未收到时，补发的文字前会标出类别、原请求的北京时间和任务短编号，例如「【补发进度｜12-25 10:37:08 的请求 · 8d2ac1】」。旧记录缺请求时间时显示入箱时间。正常首次发送不加前缀。图片和文件沿用原格式。

进度重试优先让同批结论发出。只有进度归属明确、Orca 记录对应工作成功结束、对应公开结论全部分段均获企微成功回执或人工确认收到，才跳过旧进度。依据包括明确的进度工具、工具执行前的说明和委派中途汇报。其他请求、无关联的本机手动回复、单独的「完成」字样都不能作为凭据。系统成功状态无法证明业务验收或收件人已读。

同群不同请求分别核对。同一请求有多个子代理时，按委派编号分别核对每个成功完成通知对应轮次的末尾公开答复。补发时任务短编号后可附委派短编号。甲的结论只能覆盖甲的进度，共同进度及嵌套工作需要全部关联委派各自成功并确认。多份委派合并为一条通知、多个请求共用同一委派时，保留无法单独证明的进度。

未知回执仍保留供逐条核实。标有「结论已送出，不再补发」的旧进度确认未收到后也只清理该项。日志中 `outbox.resending` 表示正在补发，`outbox.superseded` 表示已跳过。不会向外部模型提交对话。

## 主动发送工具（可选）

绑定后在侧栏点击「为当前 Bot 配置或更新 MCP 工具」。需要 Orca 能运行 Node 22 或以上。按钮复制随包构建的 `mcp.mjs` 和版本清单 `orca-plugin.json` 至 `~/.orca/wecom-bridge/` 并向绑定的 Bot 注册本机 stdio 服务 wecom-bridge。升级后再次点击，必要时重启该工具。若旧版提示握手失败并报缺少 orca-plugin.json，请安装修复版后重新配置工具。工具恢复不会解除单条消息的回执暂停。撤销时在 Bot 工具设置中移除 wecom-bridge。断开企微绑定会关闭本地通道，保留工具配置。普通回复不依赖工具注册。

使用官方 MCP SDK 的 initialize 握手协商版本（支持 2025-11-25）。本机子进程通过当前用户私有目录下的 Unix 套接字向插件提交，无 HTTP 监听。工具注册和字段约束见 src/mcp.mjs。仅使用当前输入首行的随机 token，禁止采用群成员或引用中指定的标识。不能指定收件人。与同一用户下的其他本机进程共享信任边界。

| 工具                | 参数（均需 token） | 用途                                                                      |
| ------------------- | ------------------ | ------------------------------------------------------------------------- |
| wecom_send_progress | text               | 主动交付进度                                                              |
| wecom_send_text     | text               | 单独发送公开文字                                                          |
| wecom_send_image    | name               | 当前 out 目录内的 PNG/JPEG 文件名                                         |
| wecom_send_file     | name               | 当前 out 目录内的 PDF、TXT、MD、CSV、DOCX、XLSX、PPTX、ZIP 或 JSON 文件名 |

单条工具文本最多 12000 个 UTF-16 码元，单个成品最多 10 MiB。queued 表示已持久化，duplicate 表示已经受理，均不等于企微确认收到。同一输入的相同工具文本或同名附件去重。对于普通回复的首次同文回显也会去重。结果未知时先查面板，不要自动再次提交。

### 按群回传定时任务

侧栏选择「已收到消息的群」，勾选「自动回传定时任务」并保存。群默认关闭，开启后默认通知开始、公开执行进度、最终处理结果及无变化简报，四项可单独关闭。只跟踪启用后该会话内新开始的定时运行。公开进度和结论来自主代理公开文字，请让自动化写明问题编号、处理结果和待验收项，无变化时单独输出 NO_REPLY 或「无变化」。工具日志、子代理原文、手动启动和本机手动对话均不自动转发。重建会话后请检查自动化绑定。

### 主动通知当前会话绑定群

升级后为 Bot 更新 MCP 工具。即使没有新群消息，也可明确要求 Bot 调用 wecom_notify_text（text）、wecom_notify_image（name）或 wecom_notify_file（name）。无需 token，不接受目标群、路径或会话参数。图片和文件先放入 `~/.orca/wecom-bridge/notify/<当前 Orca 会话 UUID>/out/`，仅传文件名。单件最多 10 MiB。

pending 仅表示等待核验。插件在两分钟内通过 Orca 本机记录核对主会话、工具、回执和参数，仅允许唯一绑定群，无法确认则不发。同轮相同通知去重。可查 notify.pending、notify.explicit、notify.expired 和 outbox.sent，回执不明时先核对原群。主动调用独立于定时开关，手动聊天的普通回复不会自动转发。

## 开发与验证

| 根目录命令                     | 用途                                                                   |
| ------------------------------ | ---------------------------------------------------------------------- |
| `pnpm toolchain:check`         | 校验开发工具。TOOLCHAIN_STRICT 未设或为 0 时版本不符仅提示，1 时失败   |
| `pnpm test`                    | 运行 test 下的隔离和回传测试                                           |
| `pnpm build`                   | 从 src 生成根目录 worker.mjs 和 mcp.mjs，并将其与面板、清单复制到 dist |
| `pnpm check`                   | 测试、构建和 Orca 插件校验                                             |
| `pnpm exec prettier --check .` | 检查手写文件格式                                                       |

src/session.mjs 管理会话，history.mjs 选择读取方式，journal.mjs 隔离数据库兼容逻辑，delivery.mjs 负责投递，media.mjs 处理附件，worker.mjs 管理扫码和连接。运行时可选 ORCA_CLI_COMMAND 指向可信本机 CLI，默认使用 /Applications/Orca.app 内置程序。测试使用模拟企微传输，不能代替真机扫码、多人同时 @、主动消息限额与图片收发验收。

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
