# CloudCLI Web IDE 定制

运行分支：`custom/web-ide`。基于官方 v1.37.8（`2053f3d`），保留完整上游历史。

- Fork：https://github.com/stitch626-dev/cloudcli
- 上游：https://github.com/siteboon/claudecodeui
- Mac mini 源码：`/Users/robert/Desktop/code/doit/cloudcli`
- 本机维护副本：`/Users/jiangwanli/Desktop/code/doit/cloudcli`
- 网页入口：https://cloudcli-render-entry.onrender.com/

## 已实现

桌面端常驻资源管理器，可与聊天、终端、版本控制并排使用；顶部按钮可隐藏文件树，文件夹图标可以选择其他目录。手机端继续从 Files 进入。选择文件后复用现有 CodeMirror 编辑器，支持文本编辑和保存、Markdown / HTML 预览，以及图片、PDF、音视频预览。切换文件、从文件树切换项目时保留原有未保存内容确认。

文件树使用有界批量预加载和浏览器缓存，详见下方策略。树内筛选查找已预载的文件；跨项目文件搜索继续使用原有命令面板。保留原有 Git ignore 和系统目录限制。

Star、版本/更新提示、问题反馈、社区链接已从展开和折叠侧栏移除，保留 Settings。Fork 使用 Git 合并维护更新，避免网页更新操作覆盖定制代码。

首次进入默认选择已注册的 `doit` 项目。默认项目路径由构建时的 `VITE_DEFAULT_WORKSPACE_PATH` 控制；文件夹选择器仍由运行时 `WORKSPACE_BROWSE_START` 控制。

## 文件树加速与默认预览

- **批量预载**：进入工作区一次获取根目录及附近 3 层目录；深入尚未缓存的目录时，再批量取该目录周围的内容。服务端广度优先读取，最多 96 个目录、10,000 个节点、4 路目录并发，300 ms 软预算；根目录始终完整，超过预算的目录按需加载。跳过 `.git`、`node_modules` 等目录，不递归扫描整个磁盘。
- **浏览器缓存**：按用户、项目 ID 和路径隔离目录元数据，内存与当前标签页的 `sessionStorage` 共用最多 6 个项目、约 200 万字符的缓存，缓存不包含文件内容。切项目、重开文件树、刷新网页可先显示已有目录。新鲜期 30 秒，最长保留 30 分钟；退出会清理。
- **后台更新**：缓存过期后，在展开目录、重新进入工作区或窗口重新获得焦点时更新；手动刷新、新建、删除、重命名、上传、保存会触发更新，期间保留已有树。没有常驻轮询：终端或其他工具修改磁盘后，点击刷新可立即同步。浏览器最多 3 个目录请求并行；旧项目和旧刷新请求不能覆盖当前状态。
- **服务端缓存**：20 秒有效期、最多 256 个目录 / 30,000 个节点，合并相同目录的并发请求。目录修改时间、`.gitignore` 变化、文件操作及手动刷新会让缓存失效；命中缓存仍检查真实路径，防止符号链接越界。父子工作区一起失效。
- **默认预览**。打开 Markdown、HTML 和已有的 Task Master 需求文档时直接显示渲染结果。点击已完成的文件写入或修改卡片可阅读整份文档，展开卡片可查看差异。指向第 1 行的链接也默认预览，指向后续行的链接会定位到源码。工具栏可切换源码和预览，再次点开同一文档会显示包含未保存修改的预览。
- **HTML 范围**：支持静态 HTML、内联交互、相对图片 / CSS / 普通 JS，以及 CSS 内相对图片、字体和导入。资源最多 48 个、单项 4 MiB、总计 16 MiB、4 路并发；读取过程中逐块执行体积限额，超限立即取消下载，即使响应没有 Content-Length 也有效。CSS 引用最多 3 层。使用隔离 iframe，资源从鉴权 API 获取后转换为数据，不把登录令牌传给页面。
- **HTML 边界**：内置预览不运行项目开发服务器，不支持动态 API 请求或相对 ES module 导入；`srcset` 使用备用 `src`。Vite / React 等依赖 TS、JSX 或本地模块入口的 HTML 会提示可能无法完整显示，应通过该项目自己的开发服务查看。

公网首次请求仍受 Render → Funnel → Mac mini 链路影响。此优化通过减少往返次数改善展开体验，不能消除首次联网、打开未缓存文件和保存文件的链路延迟。

## 设置、文件树与 Unicode 文本（2026-11-17）

- 文件树固定为简洁列表，移除紧凑 / 详细视图和视图切换工具栏。文件及文件夹行右侧均提供「复制路径」，复制绝对路径并显示中文成功 / 失败提示；原有右键菜单和顶部上传入口继续可用。
- 未设置语言的新浏览器默认使用简体中文，已保存的个人语言选择仍然有效。当前账号语言也已确认为 `zh-CN`。
- 文本读取识别 UTF-8 BOM、UTF-16 LE BOM、UTF-16 BE BOM；保存保留原 BOM 和编码，新建文件使用 UTF-8。未带 BOM 的文件继续按 UTF-8 处理，不猜测 GBK 等其他编码。
- 文本读取接口支持协商压缩，响应使用 `private, no-store`；媒体流保持原有字节传输方式。指定小说（2,784,040 字节，UTF-16 LE BOM）返回 1,392,019 个字符，完整文本与磁盘一致。临时完整副本通过保存 API 后逐字节不变，原小说 SHA-256 仍为 `50ce73ec3c435937fd51659ac0c878cc08aa0d7fb42fa8dbdde409f21d33d363`。
- Mac mini 已添加现有 `stitch626-dev` GitHub 凭据并配置 GitHub CLI 登录、Git 凭据助手及既有 Git 提交身份。GitHub 连接沿用本机代理；凭据只在私有运行配置中保存，不进入源码。
- 原网页浏览器安装因重新解析整个项目依赖而超时。现将 Playwright 1.65.1 安装在 `~/.local/share/cloudcli/browser-runtime/`，Chromium / Headless Shell / FFmpeg 安装在标准 `~/Library/Caches/ms-playwright/`。LaunchAgent 的 `NODE_PATH` 指向该独立运行目录，因此项目 `npm ci` 不会删除浏览器依赖。浏览器功能已启用，状态为可用，并已验证真实启动、关闭及测试会话清理。

本轮 1,171 项前端测试及 41 项 File Tree 后端测试通过，前后端类型检查与构建通过，lint 无错误（保留既有警告）。最终中文文案另通过 25 项相关回归测试。公网实际验证了文件 / 文件夹复制绝对路径和小说预览；压缩读取本次约 1.5 MB、6.1 秒，仅为单次网络样本。未登录文本读取被拒绝。完整小说的编码保存验证在 Mini 本机 API 完成；Mini 经公网回传完整副本的一次测试发生上传超时，大文件保存仍受网络速度影响。

功能提交：`cc42031`、`139069e`、`ea82c5e`。备份、构建日志、运行配置备份和验证记录位于 Mini 的 `~/.local/share/cloudcli/backups/settings-text-20261116/`，修改前提交为 `b7b7e67`。恢复源码或构建时保留运行数据库；浏览器独立目录与 GitHub 登录配置无需随代码回滚。

## 公网启动优化（2026-11-18）

- 已登录的启动过程直接读取 `/api/auth/user`，同时取得 onboarding 状态；从原来的三个串行请求降为一个。前端兼容尚未升级的后端；真正的 401/403 清理会话，临时服务器错误保留令牌。
- `@` 文件候选只在打开文件引用菜单时读取完整项目文件树；切项目、关闭组件会取消旧请求。常驻资源管理器继续使用原有有界快照。
- 文件树和目录快照在 Mini 源头协商压缩，继续使用 `private, no-store`。媒体流和 Range 行为不变。隔离实例实测完整树 1,200,759 → 78,376 字节，快照 213,329 → 19,406 字节；目录变化会影响体积。
- 编辑器、终端、设置和 PRD 编辑器按需加载；React 公共运行时单独分包，避免代码编辑器被间接带入首屏。生产构建移除 React Scan。首次加载实际资源传输约 1.42 MB → 0.93 MB（约减少 35%）。
- 对少量只读接口仅合并正在进行的相同请求，按用户令牌、路径、方法和参数隔离，响应分别 clone；完成或失败后立即释放。修改操作和后续刷新保持独立。
- Render 入口仓库 `stitch626-dev/cloudcli-render-entry` 保存当前构建的公开资源清单、精确大小和 SHA-256；Render 构建时从 Mini 拉取这些带哈希的资源，验证后生成 gzip/Brotli 文件，直接返回给浏览器。HTML、登录、API、WebSocket 和未知版本资源继续回源，不缓存项目数据。先复制新资源到 Mini，再发布 Render 清单及 Mini HTML；Mini 保留旧哈希资源，以兼容已打开的标签页。后续更新需同步两端构建，详见入口仓库 README。

验证：1,180 项前端测试、47 项 auth/file-tree 后端测试和 13 项入口代理测试通过，前后端类型检查和构建通过，lint 无错误（既有警告保留）。真实浏览器确认初始不请求完整文件树和编辑器/终端库，打开编辑器、终端、设置后按需加载且无脚本错误；临时 UTF-16 LE BOM 文件通过 API 读写中文及表情后保留原编码。Render 入口另从干净 Git 快照构建，实际拉取并校验了全部 133 个资源。

正式公网复测（Mini 当前代理出口、全新 Chromium 上下文、已有登录令牌）：冷启动 DOMContentLoaded 3.4 秒、项目列表 8.2 秒、文件树 10.7 秒；再次打开文件树 3.9 秒，资源网络传输为 0。首屏传输 813,016 字节，相比原版 1,420,491 字节减少约 43%；三项首屏资源均确认来自 Render。本次主 JS gzip 下载 2.2 秒，解压后 SHA-256 与本地构建一致。测试时正式后端仍等待空闲切换，前端兼容旧后端而执行两个鉴权相关请求；后端切换后的单请求启动在隔离实例验证。以上是单次网络样本，未提交真实 AI 任务，不代表模型首字速度。

功能提交 `f528a0a`，入口提交 `170798c`。私有备份与验证资料：`~/.local/share/cloudcli/backups/performance-20261118/`。后端部署由该目录 `deferred-deploy.mjs --deploy-after-idle` 独立执行（进程号保存在 `deployment.pid`），等待发起优化的进程退出且所有运行会话连续空闲 30 秒，避免中断承载本次任务的服务。切换后检查登录、未登录拒绝、项目列表、两类文件树压缩和前端校验值；失败自动恢复旧后端，不覆盖数据库。4 小时仍未空闲则不重启。最终状态以 `deployment-status.json` 为准；`verified` 表示正式后端已切换并通过验收。

修改前构建位于 `build-before.tar.gz`，修改前源码为 `3f6e400`。手动恢复时先确认并停止上述部署脚本进程，保留数据库和用户工作文件；只恢复构建后再重启原 LaunchAgent。公网延迟仍受公司网络、Render 区域及 Funnel 链路影响，本轮性能采样来自 Mini，不代表公司电脑的固定耗时。

## Google Antigravity 对话

在项目里点「新建会话」，打开模型卡片，展开 Antigravity，选择 Google 账号可用的模型。模型名称和 ID 来自当前服务器上的 `agy models`。不同账号、地区或时间可能返回不同列表。网页保存 CloudCLI 会话和原生 ACP 会话的对应关系，刷新后可以从原地址继续。

「设置 → 智能体 → Antigravity → 账户」显示登录状态和 CLI 版本。首次登录可在此启动 Google 授权，或在运行 CloudCLI 的服务器执行 `agy acp --login`。若显示「待验证」，点击「验证 Google 账号」完成 Google 的账号验证，然后刷新网页。服务默认查找 `~/.local/bin/agy` 及 PATH，也可以通过 `AGY_CLI_PATH` 指定可执行文件。

「权限」页设置账号默认值，聊天输入框可以单独指定当前草稿或会话的权限。默认模式将 CLI 的审批请求显示在对话里。接受编辑模式使用 ACP 原生 `accept-edits`。点击「拒绝」会拒绝工具并停止本轮。回复进行中可用输入框右侧的停止按钮中止当前会话。

## 构建与运行命令

Mac mini 已安装依赖，继续使用原 `com.robert.cloudcli` LaunchAgent 和原端口 3001。

```sh
cd /Users/robert/Desktop/code/doit/cloudcli
export PATH="$HOME/.local/share/cloudcli/node/bin:$PATH"
VITE_DEFAULT_WORKSPACE_PATH=/Users/robert/Desktop/code/doit npm run build
launchctl kickstart -k gui/$(id -u)/com.robert.cloudcli
```

首次部署或依赖变更时先运行 `npm ci`。运行身份、数据库、代理配置和登录文件继续保存在 Mac mini 私有运行目录 `~/.local/share/cloudcli/`，不在代码仓库内。

## 合并官方更新

`origin` 指向自己的 Fork；`upstream` 指向官方仓库。定制代码与官方主分支分开维护。

```sh
git switch custom/web-ide
git status --short
git fetch upstream
git log --oneline HEAD..upstream/main
# 确认工作区已提交后合并；有冲突则保留定制需求并手动解决。
git merge upstream/main
npm run test:client
npm run typecheck
npm run build
git push origin custom/web-ide
```

合并不会自动部署。Mac mini 更新代码后按上面的构建与运行步骤操作；Mini 上的构建需要带默认工作区环境变量。GitHub 的 Sync fork 可用于同步官方 `main`，定制运行分支仍需合并、验证后再部署。

## 验证与回滚

2026-11-16 文件树加速 / 默认预览更新（功能提交 `a6f128e`）：完整 1,165 项前端测试、35 项 File Tree 后端测试通过；前后端类型检查、Mac mini 前后端构建通过，lint 无错误（保留既有警告）。覆盖缓存隔离、并发失败、刷新/切项目竞态、隐藏面板时保存与退出、HTML 资源流式限额及默认预览切换。

本轮实测 `doit` 快照一次返回 78 个目录、457 个条目、约 105 KiB，包含 `cloudcli/src`；Mini 冷读 9–19 ms、缓存命中约 3 ms，公网两次采样约 2.3 秒和 3.1 秒。旧版依次读取根、`cloudcli`、`src` 的三个公网请求约 2.7 / 7.9 / 7.7 秒。网络存在波动，样本仅用于说明减少逐层往返的收益，不是固定时延保证。`truncated: true` 表示仍有更深目录等待按需加载，不代表返回了残缺的目录列表。

公网 HTML 已与 Mini 的最新 `dist/index.html` 逐字节比对一致。浏览器已验证缓存展开、HTML 默认预览、相对 CSS / SVG 图片与外部 JS 按钮交互；Markdown 默认预览和源码切换通过自动测试，另通过实际保存接口验证 Markdown 写入 Mini 磁盘。未登录快照返回 401，越界目录返回 403。

本轮回滚与验证资料位于 Mini 的 `~/.local/share/cloudcli/backups/tree-preview-20261116/`：`previous-commit.txt`、`source.tar.gz`、`build.tar.gz`、`build.log`、测试/类型检查日志与 `verification.json`。回滚可恢复原提交 `07842aa` 并按上方步骤重建；数据库不在源码备份内，也不应覆盖。

### 首次 Web IDE 部署记录

2026-11-16：23 项 File Tree 后端测试、88 项相关前端测试、完整 1,132 项前端测试通过；前后端类型检查、前后端构建通过。Lint 0 错误，项目仍有既有警告。修正了既有侧栏测试缺少 `backgroundSessionIds` 参数导致的类型检查失败。

本次部署后，本机 `doit` 根目录、CloudCLI 目录、src 目录及主目录选择器约 2–7 ms，文件树响应不含递归子目录。未登录返回 401，越界目录返回 403。公网加载时间另受 Render 唤醒和网络链路影响；本轮公网项目列表约 3.25 秒、根目录文件树约 5.36 秒。

正式网页已实际验证默认打开 `doit`、展开文件夹、切换到 `cloudcli` 工作区、Markdown 预览、Files 视图填满编辑区，以及编辑保存后内容写回 Mini 磁盘。

修改前源码与前端构建备份：`~/.local/share/cloudcli/backups/web-ide-20261116/source-and-dist.tar.gz`；原有未提交改动另存 `existing-changes.patch`。测试、构建和接口验证日志位于同一私有目录。回滚时先保留当前改动，再恢复备份或检出本分支的上一个提交，重新构建并重启；不覆盖运行数据库。
