# JumpServer WebLite

Luna 工作区中的独立 Electron 浏览器，用于替换内置 Chrome。Tinker 仍负责 RemoteApp 启动，浏览器直接复用 `packages/web-proxy` 的代填、登录脚本、交互区域、成功 selector 和安全输入控制。客户端也使用同一份实现。Applet 清单及其发布包由 `jumpserver/terminal/applets` 维护；本仓库只构建可部署的 WebLite 应用安装包。

直接运行 `weblite.exe` 且不传入 Tinker 启动管道时，会打开轻量浏览模式。地址栏支持输入 HTTP/HTTPS 地址，并保留后退、前进和刷新；该模式不读取账号凭据、不连接 Koko，也不启用 Web 录像。收到 Tinker 启动参数时，地址栏只读，显示当前页面的完整 URL，并随登录重定向更新，导航继续执行白名单与安全登录约束。

Applet 清单声明 `exec_type: exe` 和 `stdin: true`，接收通用 `AppletArgs` JSON。WebLite 从 `asset.address` 解析并打开完整地址；即使 `autofill` 为 `none`，也不需要手工输入地址。如果启动后显示 JumpServer 官网且地址栏可编辑，说明进入了独立浏览模式，应检查清单的 `stdin: true` 是否生效、Tinker 是否支持通用 JSON 启动管道。MSI 部署的清单固定指向 `%ProgramFiles%/JumpServer/WebLite/weblite.exe`，直接运行 Electron 并保留启动管道和进程生命周期；不再经过额外启动器，升级无需修改可执行文件路径。

Windows 上 Electron 将 `process.stdin` 替换为空流，WebLite 必须直接读取继承的标准输入描述符 `0`。未包含此修复的版本即使收到正确的 Applet 管道，也会误进独立浏览模式并打开官网。

启动配置错误会在原生弹窗中显示失败阶段、错误类型和具体原因，例如 `success_selector` 格式无效；账号密码和原始启动 JSON 不进入弹窗或启动错误日志。格式正确但页面中找不到成功标记时，浏览器已启动，会在提交后提示 `success_selector` 检测超时。RemoteApp 运行的是 Windows 发布机安装的 WebLite，更新本地 Luna 客户端不会更新发布机；如果仍只看到“WebLite 启动失败，请重试”，需检查发布机实际运行的安装包和清单指向的可执行文件。

独立浏览模式也保留完整错误反馈：页面加载失败显示 Chromium 错误原因；页面进程异常退出显示退出原因和退出码。主进程异常、界面初始化失败、Vue 异常和未处理的异步错误统一通过原生弹窗报告；界面无法调用主进程时，在窗口内显示错误文本，避免只留下空白窗口。

## 连接链路

```text
Core 连接令牌 → Tinker 领取并消费令牌
                    ↓ 通用 AppletArgs JSON / stdin 管道
                WebLite 应用 → 发布机可访问的 Web 资产
                    ↑
              现有 RemoteApp / RDP 显示与录像
```

通用 Applet 启动只使用直连模式。WebLite 不连接 Koko、不启动自身 Web 录像，也不创建第二个 Web 审计会话。发布机必须能够访问资产和登录流程中的 SSO 地址。

社区版和企业版均可配置 Website 资产的访问白名单和基础代填。配置资产的脚本模式、成功选择器和交互区域选择器需要有效的企业版许可证。

Tinker 原样传入 `asset`、`account`、`platform` 等通用连接数据，不识别 Applet 名称、不组装 Web 专属参数。WebLite 优先使用 `asset.spec_info` 的登录配置，未设置代填模式时回退到对应平台协议配置；安全模式来自平台配置，匿名账号 `@ANON` 关闭代填。数据通过管道传入，不进入命令行或环境变量。主进程读取并校验启动管道，渲染进程只获得显示配置。凭据只允许在资产或脚本明确指定的 origin 领取一次，关闭、失败或完成登录时释放引用。每次启动使用独立临时 profile 和内存网站 session，可并发运行。

基础代填的用户名、密码、提交、成功和交互区域选择器均可独立留空。未配置提交选择器时仅代填，保留页面输入并交还操作，用户可手动登录；此时不进入受保护的交互区域流程、不等待成功标记，也不会显示为已提交或登录成功。配置了提交选择器时仍按已配置的交互区域和成功标记执行自动登录。非空选择器仍需格式正确，已配置的登录元素仍需等待页面加载并通过校验。

Website 资产的 `allowed_urls` 为可选访问白名单：留空允许所有站点；配置后只允许导航到资产地址所属站点和列表中的 HTTP/HTTPS origin（协议、主机、端口，不含路径或通配符）。同一策略用于页面链接、重定向、弹窗和登录脚本中的 `open`；子页面和图片、脚本等资源不受此导航策略限制。Tinker 通过启动管道传入该字段，桌面客户端通过资产详情传入，共用浏览器导航校验。

HTTPS 资产支持自签名证书和私有 CA。仅在当前网站的独立 session 中，对资产地址、访问白名单和登录脚本 origin 明确指定的 HTTPS 主机放行 `ERR_CERT_AUTHORITY_INVALID`；独立浏览模式也支持地址栏手动输入的 HTTPS 主机。其他主机及其他证书错误继续使用 Chromium 校验。信任按主机匹配，不区分端口，不随页面重定向自动扩大，也不修改系统证书库。自签名的 SSO 中转站或资源主机需显式配置，或在发布机安装可信 CA。

RDP 录像保持原有行为，会记录交互验证区域。WebLite 中的账号密码保护继续生效；交互区不能与凭据输入区域重叠。

## 启动兼容性

WebLite 保留旧的 `target_url` / `login` JSON 输入兼容，以便分阶段升级；新 Tinker 只按清单发送通用 `AppletArgs`。旧的代理和录像字段会被忽略，WebLite 始终直连资产，当前 Core/Tinker 不再提供 Web Proxy 地址或 Web 录像部署选项。

## 代填调试日志

WebLite 和桌面客户端共用代填阶段日志。WebLite 默认不写调试文件。排查发布机闪退时，给启动 WebLite 的进程设置环境变量 `WEBLITE_DEBUG_DIR`，值为会话账号可写的本地绝对目录，例如 `C:\WebLiteLogs`。确保新启动的 Tinker 会话继承此变量，并限制目录访问权限。每个进程同步写入独立的 `weblite-<时间戳>-<进程号>.log`，关闭窗口后仍会保留。排查结束后取消变量并清理文件。目录不可写时会输出警告，连接仍可继续。

默认不显示代填诊断弹窗，开启日志也不会暂停登录。需要交互排查时，仅对本次测试进程传入 `--web-autofill-alerts`。WebLite 和桌面客户端只在捕获到当前会话的异常时弹窗。主进程在原生调用中直接退出时可能来不及弹窗。WebLite 不读取或展示上一次运行的诊断信息。多人共用发布机时，请为各账号配置独立且限制访问权限的日志目录，不要在公共启动参数中启用弹窗。

手动启动时也可以用 `--enable-logging` 将阶段输出到控制台。只需提供与本次连接相关的 `web proxy autofill` 行，避免分享原始启动参数或 Chromium 完整日志。最后一个阶段表示进程执行到的位置，不能单独证明崩溃原因。

`capturePage` 在代填前截取登录页预览，随后客户端隐藏真实页面，再领取凭据。预览只用于界面展示，调试文件不包含截图、登录参数或页面内容。匿名访问跳过该预览。WebLite 自身不启动 Web 录像。

## 构建与验证

在 Luna 仓库根目录：

```sh
pnpm install --frozen-lockfile
pnpm weblite:test
pnpm --dir applets/weblite typecheck
pnpm weblite:build
pnpm --dir applets/weblite test:runtime
pnpm --dir electron test:web-proxy:interaction
pnpm weblite:package
```

`test:runtime` 启动真实 Electron，使用本地测试站验证资产地址自动打开（含查询参数和片段）、托管地址栏跟随重定向显示完整地址、独立浏览地址栏保留完整地址、无账号代填和匿名账号的地址启动、平台配置回退、无 Koko 的基本/脚本登录、同名账号空密码代填、延迟分块启动管道、隐藏成功元素的处理、IPC 隔离和窗口退出，还会验证旧版代理/录像参数不会启用 Koko，渲染进程无法启动 Web 录像。HTTPS 用例使用 OpenSSL 临时生成自签名证书，验证自动登录和独立浏览，需要测试环境提供 `openssl`。交互回归覆盖验证码输入、按钮点击、拖动、失败后再次验证及脚本流程。

设置环境变量 `WEBLITE_EXECUTABLE` 为打包后的实际 `weblite.exe` 绝对路径，再运行 `test:runtime`，可对独立包执行同一套启动管道回归，避免仅测试内存流而漏掉 Windows / Electron 的标准输入差异。

Windows x64 安装包输出到 `release/weblite/JumpServer-WebLite-<version>-x64.msi`。这是一个 per-machine MSI，会将完整运行时直接安装到 `C:\Program Files\JumpServer\WebLite\`，其中只有一个真实的 `weblite.exe`，没有 `app-<version>` 子目录或外层启动器。安装包保留原有 UpgradeCode，由 Windows Installer 升级旧部署；升级前关闭所有 WebLite 会话。新版 MSI 与固定路径的 applet 清单需要一起部署，旧 MSI 的根目录仍是启动器。无需预装 Chrome、ChromeDriver 或 Python。CI 只发布这个安装包，不附带 applet 的 `manifest.yml`、`setup.yml` 或独立图标文件。

Windows 签名复用 `scripts/windows-sign.ts` 和 `scripts/sign-ci.ps1`，仅在 GitHub Actions 中启用，本地构建跳过签名。Action 复用 `SIGNPANEL_URL` 和 `SIGNPANEL_API_TOKEN`；手动构建通过 `windows_sign_mode` 选择模式，标签构建读取仓库变量 `WINDOWS_SIGN_MODE`，默认均为 `optional`，也支持 `required` 和 `off`。`optional` 在签名失败时警告、保留原文件并跳过后续签名，继续构建和发布；`required` 在签名或验签失败时中止；`off` 完全跳过签名。

打包流程在制作 MSI 前签名 `weblite.exe`，再签名最终 MSI；下载和 Authenticode 校验通过后才替换原文件。CI 上传前会检查最终 MSI 和解包后的实际 `weblite.exe` 的签名，发布校验和从最终产物生成。

## 联合发布

1. 构建并发布支持清单 `exec_type: exe` 和 `stdin: true` 的 Tinker 安装器；正式发布时同步调整 Core 的 `TINKER_VERSION`，不能仅凭旧版本号判断支持情况。
2. 将 WebLite MSI 部署到 Windows 发布机。Applet 的清单、图标及安装对接由 `jumpserver/terminal/applets` 维护，不从 Luna 的 Action 产物生成。
3. 发布 Core 和 Lina 的配套变更。Core 默认安装 `weblite`，不再安装 Chrome applet 或 Chrome/ChromeDriver；迁移 `0012_retire_builtin_chrome` 停用已有内置 Chrome，保留其配置和发布记录。
4. 同时部署新版 Tinker、新版 WebLite 和含 `stdin: true` 的 Applet 清单，选择新连接方式验证。旧 WebLite 不识别通用参数，不能只更新 Tinker 和清单。这里的本地构建不会执行数据库迁移、发布资源或升级 Windows 发布机。

共享浏览器支持登录完成后的 `window.open`、`target="_blank"` 链接和表单，作为同一窗口内的子标签页打开。父页面保持运行，子页保留 Chromium 的 `opener`、`postMessage` 和同会话 Cookie；子页沿用资产白名单、安全模式、代理和证书策略。每个会话最多 16 个页面，结束会话会关闭全部子页。WebLite 沿用 RDP 录像；桌面 Website 录像在同一视频时间线中记录当前选中的页面，后台子页保持运行但不单独录制。登录代填期间仍禁止弹窗；旧 Chrome 的 `select_frame`、独立弹窗登录没有迁入，遇到不支持的脚本会明确失败。直连模式不自动建立资产网关隧道，需要发布机网络可达。Windows RemoteApp 的焦点、并发、实际 RDP 录像和发布机安装仍需在 Windows 环境联调。
