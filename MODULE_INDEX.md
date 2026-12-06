# Freedom Antigravity 功能模块索引（Module Index）

> **维护提示（每次改动后必看）**：每次完成代码、目录结构或核心链路改动后，请回看本索引对应的模块职责、路径链接与联动清单是否有发生变化；如有变化，务必把本索引一并同步更新，避免文档与代码漂移。

本文档按**功能域**与**常见改动诉求**索引全项目模块职责，便于快速定位代码、接口、样式与测试位置，避免翻找整个目录。

---

## 一、快速定位表（按修改目标）

| 你要修改 / 排查什么 | 先看这些核心文件 |
| --- | --- |
| **启动、端口、CORS 与主路由分发** | [server.mjs](./server.mjs)、[run.ps1](./run.ps1)、[run.sh](./run.sh)、[setup.ps1](./setup.ps1)、[setup.sh](./setup.sh) |
| **原生 ACP 模型执行、队列、插队与 Goal Mode** | [lib/acp-runtime.mjs](./lib/acp-runtime.mjs)、[lib/acp-events.mjs](./lib/acp-events.mjs) |
| **自定义供应商（OpenAI/Anthropic/Gemini）推理与工具循环** | [lib/custom-runtime.mjs](./lib/custom-runtime.mjs)、[lib/proxy-http.mjs](./lib/proxy-http.mjs)、[lib/model-catalog.mjs](./lib/model-catalog.mjs) |
| **子代理、蜂群、提问卡、计划审批与跨会话读取** | [ask-mcp.mjs](./ask-mcp.mjs)、[lib/subagent-runtime.mjs](./lib/subagent-runtime.mjs)、[notify-nudge-hook.mjs](./notify-nudge-hook.mjs)、[public/dsh-subagents.js](./public/dsh-subagents.js) |
| **会话落盘、置顶排序、历史裁剪/压缩、撤回与导出** | [lib/session-store.mjs](./lib/session-store.mjs)、[lib/routes-sessions.mjs](./lib/routes-sessions.mjs) |
| **对话消息、思考块、工具连续汇总与步骤/审批卡片渲染** | [public/dsh-turn-render.js](./public/dsh-turn-render.js)、[public/dsh-tools-ask.js](./public/dsh-tools-ask.js)、[public/dsh-markdown.js](./public/dsh-markdown.js) |
| **输入框、附件上传（200MB）、图片涂鸦与文件预览编辑器** | [public/dsh-composer.js](./public/dsh-composer.js)、[public/dsh-media-preview.js](./public/dsh-media-preview.js)、[lib/document-preview.mjs](./lib/document-preview.mjs)、[lib/routes-fs-attachments.mjs](./lib/routes-fs-attachments.mjs) |
| **左侧会话列表、搜索（Ctrl+F）、引用回复与大纲条** | [public/dsh-sidebar.js](./public/dsh-sidebar.js)、[public/dsh-search-quote.js](./public/dsh-search-quote.js) |
| **左右侧边栏贴边呼出/离开范围、右侧工作台、蜂群看板与 Side Chat** | [public/dsh-right-panel.js](./public/dsh-right-panel.js)、[lib/routes-sidechat-admin.mjs](./lib/routes-sidechat-admin.mjs) |
| **Gemini 网页内嵌弹窗（预加载缓存）与浏览器 CDP 实时投屏** | [public/dsh-gemini-browser.js](./public/dsh-gemini-browser.js)、[lib/cdp-browser.mjs](./lib/cdp-browser.mjs)、[lib/routes-browser.mjs](./lib/routes-browser.mjs)、`extensions/gemini-embed/` |
| **账户登录、口令鉴权、Gitee 私人令牌、额度面板（Google + Kimi Code + 任意自定义供应商）、Token 账本** | [lib/auth.mjs](./lib/auth.mjs)、[lib/keystore-settings.mjs](./lib/keystore-settings.mjs)、[lib/gitee.mjs](./lib/gitee.mjs)、[lib/quota.mjs](./lib/quota.mjs)、[lib/token-ledger.mjs](./lib/token-ledger.mjs)、[public/dsh-auth.js](./public/dsh-auth.js)、[public/dsh-account-quota.js](./public/dsh-account-quota.js) |
| **设置中心、快捷键、主题视觉、氛围声景与离线翻译** | [public/dsh-settings.js](./public/dsh-settings.js)、[public/dsh-ambience.js](./public/dsh-ambience.js)、[lib/translate.mjs](./lib/translate.mjs)、[translate-server.py](./translate-server.py) |
| **页面骨架、通用状态/图标、主题样式与自动化测试** | [public/dsh.html](./public/dsh.html)、[public/dsh.css](./public/dsh.css)、[public/dsh-core.js](./public/dsh-core.js)、[public/dsh-icons.js](./public/dsh-icons.js)、[public/dsh.js](./public/dsh.js)、[tests/smoke.mjs](./tests/smoke.mjs) |
| **独立轻量手机端 PWA（`/m`）** | [public/m.html](./public/m.html)、[public/m.css](./public/m.css)、[public/m-core.js](./public/m-core.js)、[public/m-chat.js](./public/m-chat.js)、[public/m-views.js](./public/m-views.js)、[public/m.webmanifest](./public/m.webmanifest)、[public/m-sw.js](./public/m-sw.js) |

---

## 二、后端核心域（`server.mjs` + `lib/` + 辅助进程）

### 1. 入口、MCP 协同与守护进程
- **server.mjs**：主网关与 HTTP/SSE 入口，初始化服务工厂、静态资源（含 gzip/ETag/缓存头）、协作规范与模块索引同步提醒组装及路由分发。
- **ask-mcp.mjs**：注入 `agy` 与子代理的 stdio MCP 服务，提供 `ask_user`、`notify_user`、`exit_plan_mode`、`subagent_*`、`read_session`，转发至 `/_internal/*`。
- **notify-nudge-hook.mjs**：`agy` 工具调用后生命周期钩子，通过 `/_internal/nudge-check` 检测连续多轮未同步进展时提醒汇报。
- **translate-server.py**：本地 Python 翻译 sidecar，提供混元 `Hunyuan-MT-7B` 与 `Argos en-zh` 双引擎离线翻译及缓存。
- **run.ps1** / **run.sh** / **setup.ps1** / **setup.sh** / **.gitattributes**：Windows 与 macOS/Linux 一键环境初始化、单实例自守护重启与跨平台脚本行尾规范（可选 MCP 插件与 Skills 不强捆绑进安装器）。

### 2. 配置、凭据、代理与模型（`lib/`）
- **lib/auth.mjs**：工作台单口令 `scrypt` 校验、`HttpOnly` 签名登录 Cookie 签发/校验、防爆破限频及口令修改/锁定路由（`/api/auth/*`）。
- **lib/keystore-settings.mjs**：`settings.json` 加载/落盘/脱敏（`publicSettings`）、Windows DPAPI + AES-256-GCM 密钥封印、系统凭据读写桥接与头像缓存。
- **lib/gitee.mjs**：Gitee 私人令牌验证（支持 Bearer 与 `access_token` 自动回退及环境变量兜底）、REST v5 代理请求与内存级凭据安全克隆（密钥不出服务端）。
- **lib/proxy-http.mjs**：代理环境探测（默认 `7897`）、`overseas-only` 分流、HTTP/HTTPS 长连接池复用与建连预热、上游流式请求及供应商模型探测。
- **lib/model-catalog.mjs**：ACP 模式/模型格式化、`custom:<provider>:<model>` 解析、思考档位规范化与模型上下文上限映射。

### 3. 会话、账本、配额与翻译（`lib/`）
- **lib/session-store.mjs**：`sessions-index.json` 与 `sessions/<id>.json` 分片原子存储、中断回合断点持久化、上下文成分占用统计（规则/技能/摘要/对话/工具/附件）、未回答提问/待审批状态判定、历史切片/检索/摘要压缩、工具大文本与 diff 裁剪。
- **lib/token-ledger.mjs**：`token-usage.json` 本地账本，按同渠道与基础模型归并主模型、子代理及各思考档位用量，并按今日/本周/本月/自定义日期区间与自定义供应商维度聚合 Token 消耗。
- **lib/quota.mjs**：Google Antigravity CLI / Cloud Code OAuth、Kimi Code 以及 MiniMax（兼容国内/国际多域名与新版 M-Plan 百分比模式）/DeepSeek/OpenRouter 等任意自定义供应商额度、余额与模型列表实时同步（未开放查询接口的供应商兜底展示本机 Token 消耗）。
- **lib/translate.mjs**：管理 `translate-server.py` 进程与翻译请求调度。
- **lib/skills.mjs**：扫描项目与本地目录的 `SKILL.md` 元数据（含内存缓存与按需刷新）及启用状态。

### 4. 执行引擎、事件流与 HTTP 路由（`lib/`）
- **lib/acp-runtime.mjs**：按工作区管理 `agy` ACP 子进程、槽位池预热、每 6 轮规则/技能精简注入、跨会话引用按开关控制、消息排队/插队（Steer）、计划/蜂群模式协作（运行中蜂群成员/子代理/后台任务免受 90 秒静默超时误杀）、Goal Mode 自动续轮与服务重启中断回合自动续跑。
- **lib/custom-runtime.mjs**：自定义渠道（OpenAI / Responses / Anthropic / Google）多步工具调用循环、内置 `exit_plan_mode` / `swarm`、只读计划拦截、接口参数兼容记忆免重试、零门槛流式直吐与断流续跑。
- **lib/acp-events.mjs**：ACP/自定义事件归并分发、TTFT / 真实 `tok/s` 遥测、Steps / Swarm / 计划审批状态同步及工具调用汇总源数据整理。
- **lib/subagent-runtime.mjs**：跨渠道/跨模型子代理派生、异步等待、续聊恢复、停止与闲置清理。
- **lib/document-preview.mjs**：PDF / DOCX / XLSX / CSV / TXT / ZIP 附件在线预览提取（含 32MB 大文档保护）与表格/文档编辑写回。
- **lib/cdp-browser.mjs**：托管 Chrome/Edge 探测与后台异步拉起、按会话隔离标签页与右侧栏自适应分辨率 CDP 实时投屏推流。
- **lib/routes-sessions.mjs**：`/_internal/*` 与 `/api/sessions`、`/api/session/:id/*`（流、发送、停止、撤回、计划审批、蜂群消息、分叉、压缩、上下文明细、Goal、导出、子代理控制）及 `/api/context/preview`。
- **lib/routes-sidechat-admin.mjs**：健康检查、设置（含缓存失效与上游预热）、供应商测活、翻译、Skills 管理、日志导出、Side Chat、Token 账本与 Google 登录。
- **lib/routes-fs-attachments.mjs**：最大 200MB 流式附件上传/下载/在线预览写回、剪贴板文件及路径读取、本机文件原子写回（文本整份写回；表格单元格 / Word 段落按结构写回，拒绝把文本覆盖到 xlsx/docx 上）与工作区目录浏览/新建/树读写（严格限域在已注册工作区内）。
- **lib/routes-browser.mjs**：`/api/browser/*` 实时画面控制（含视口动态 resize 与会话隔离停止）与 `/api/gemini/embed` 嵌入桥接。

---

## 三、前端模块结构（`public/` + `extensions/`）

按 [public/dsh.html](./public/dsh.html) 加载顺序与功能分工：

| 模块 | 职责分工 |
| --- | --- |
| **dsh-icons.js** / **dsh-i18n.js** / **dsh.css** | SVG 图标表与厂商徽标、中文词条映射、全站双主题、离线默认字体与响应式样式。 |
| **dsh-auth.js** | 极简零线悬浮口令登录门禁（支持画布透视与随页切色）、首登「选择重力模式」三栏引导页（动态画布 / 外观 / 环境音）、奇点波纹开屏动画及锁定控制。 |
| **dsh-core.js** | 全局状态 `S` / `UI`、API 封装、按模型真实窗口对齐的上下文占用环与成分透视弹窗（支持一键压缩）、左侧栏自动隐藏应用逻辑、输入框上方信息栏字段配置与代码级扩展接口（`window.AgyComposerBar`）、通用弹窗/选择器、头像裁剪压缩、账户展示与快捷键匹配基础。 |
| **dsh-markdown.js** | Markdown 渲染、代码高亮/复制、本地文件链接点击打开与内联图片解析。 |
| **dsh-sidebar.js** | 左侧工作区分组/会话列表（含待回答/待审批标签）、置顶固定排序/拖拽调序/归档/重命名（含手机端长按触发操作菜单）、历史回放分片加载（默认最近 2 轮，回看早先历史 10 分钟无点击或切换会话时立即收纳至最近 2 轮并释放后端长会话缓存）、草稿持久化与 `reset`/`openSession`。 |
| **dsh-turn-render.js** | 对话消息、思考折叠、工具连续汇总（Activity Run）、回合底部融合汇总卡（阶段汇报时间线与文件修改同卡标签切换）、回合总耗时徽标、计划审批卡、撤回与 SSE 事件总分发。 |
| **dsh-tools-ask.js** | 工具卡片与 Diff 展示、执行计划（`planbox`）、权限授权、停靠问答与计划审批队列（`#askDock`）、回合收尾汇总联动与耗时速度徽章。 |
| **dsh-media-preview.js** | 全屏图片查看与涂鸦标注、文档/表格/本地 Markdown 在线预览编辑分栏与自动保存弹窗（含阅读滚动与 Sheet 页签位置记忆）。 |
| **dsh-composer.js** | 富文本输入框（含高透光文字描边）、200MB 附件上传与大图分流、跨会话 UUID 即时预览与未开启一键启用条（`#sessionRefDock`）、工作模式（目标/计划/蜂群）、`/` 与 `@` 补全、乐观即时排队条与跨会话安全撤回。 |
| **dsh-gemini-browser.js** | Gemini 中央弹窗生命周期（后台预加载与 30 分钟缓存）、扩展通信、右侧极简浏览器实时投屏与轮次自动收起/防重弹。 |
| **dsh-right-panel.js** | 左右侧栏圆角悬浮、贴边悬停呼出/离开范围（支持在设置中切换自动隐藏或常驻显示，常驻收起后顶栏提供展开按钮，与历史目录大纲独立判定）/拖宽记忆、右侧多标签容器（文件树预览与 Markdown 预览/编辑自动保存、点选表格/Word/PDF 直达在线预览编辑弹窗、Side Chat、子代理、可交互蜂群看板、浏览器投屏）。 |
| **dsh-subagents.js** | 输入框上方状态胶囊条（按设置字段显隐、支持右键菜单快速开关字段并渲染 `window.AgyComposerBar` 代码注册扩展项）、子代理列表浮窗、主对话内子代理分组卡片、右侧固定元信息+独立滚动子代理检视器及拖拽引用。 |
| **dsh-account-quota.js** | 账户弹出菜单、Google 登录流程、Google + 任意已配置自定义供应商自动生成额度/余额/Token 消耗页签（自动去重旧版重复 Kimi Code 页签）、Token 消耗统计视图。 |
| **dsh-search-quote.js** | 会话内 `Ctrl+F` 全量搜索（二次触发浏览器原生搜索）、主对话/右侧文件预览/文档弹窗划词一键引用（含路径行号发往主对话或侧边快问）与全站本机离线翻译浮窗、右侧大纲进度条。 |
| **dsh-settings.js** | 多标签设置中心（通用外观/字体/侧边栏自动隐藏/输入框上方信息栏字段、账户、智能体与跨会话读取开关、供应商、浏览器/MCP、插件/Skills、快捷键、关于、已归档）。 |
| **dsh-ambience.js** / **dsh.js** | Canvas 动态主题（120FPS 上限与静止 10 秒平滑降频 30FPS / 操作瞬时恢复 120FPS、无上限连按切色，为登录与主题选择页提供实时透视画布）/Web Audio 环境音/交互反馈音效，以及应用引导入口（事件绑定、剪贴板智能粘贴、全局快捷键含 `Shift+[/]` 切置顶会话、空白侧边区滚轮阻尼切置顶会话、草稿同步）。 |
| **extensions/gemini-embed/** | Chrome/Edge 解压缩扩展（`manifest.json`、`rules.json`、`background.js`、`content.js`、`gemini.css`、`icons/`），解除 Gemini iframe 限制、同步主题并透传弹窗/额度/主题快捷键。 |
| **m.html / m.css / m-core.js / m-chat.js / m-views.js / m.webmanifest / m-sw.js** | 独立手机端轻量 PWA（`/m`）：专攻竖屏单手触控交互（支持双指缩放、iOS 键盘顶栏稳态与统一底部抽屉输入/确认），包含口令门禁、抽屉会话管理（长按置顶/重命名/分叉/归档/导出 Markdown/删除）、对话流、停靠问答与计划审批、全屏文件预览、浏览器实时画面触控、子代理与蜂群看板、Side Chat、全渠道上下文/额度/账本弹层与同步设置（跨会话开关/离线翻译引擎/字号调节）。 |

---

## 四、测试、运维脚本与内置规范（`tests/` + `tools/` + `skills/`）

- **tests/smoke.mjs**：隔离临时端口与数据目录运行 `npm run check`，验证静态脚本语法与全局依赖顺序、模型目录及核心 HTTP 接口。
- **tools/agy-update.mjs**：检查并更新本机 `agy` CLI 版本。
- **tools/browser-mcp-mode.mjs**：切换浏览器 MCP 参数模式（`slim` / `verify` / `full`）。
- **tools/agy-cred-read.ps1** / **tools/agy-cred-write.ps1** / **tools/agy-cred-delete.ps1**：Windows 凭据管理器中 `agy` OAuth 令牌读写与清理辅助脚本。
- **skills/doc-discipline/SKILL.md**：项目内 `.md` 文档新建、改写与防冗余临时文件约定。
- **skills/gitee-repo/SKILL.md** / **skills/gitee-repo/scripts/gitee-cli.mjs**：按需触发的 Gitee 仓库操作技能（经 `/_internal/gitee` 本地代理执行，密钥不进模型上下文）。
- **README.md** / **README.en.md** / **.env.example** / **.github/workflows/check.yml** / **docs/images/** / **presets/** / **public/assets/**：中英文精简说明文档、CI 轻量冒烟检查、环境变量模板、WebP 展示截图、MCP/Skill 自选预设模板，以及全端反重力品牌图标包（`favicon.svg`、`favicon.ico`、`logo.svg`、PWA 多尺寸与自适应图标）、离线字体与吉祥物静态资源。

---

## 五、核心主链路流向（端到端排查路径）

1. **对话执行与实时推送流（双通道合流）**
   - 发送入口（[public/dsh-composer.js](./public/dsh-composer.js)）→ 路由分流（[lib/routes-sessions.mjs](./lib/routes-sessions.mjs)）：
     - 原生 CLI 通道：走 [lib/acp-runtime.mjs](./lib/acp-runtime.mjs) 处理工作区进程、消息排队/插队与 Goal 自动续轮。
     - 自定义供应商通道：走 [lib/custom-runtime.mjs](./lib/custom-runtime.mjs) 经 [lib/proxy-http.mjs](./lib/proxy-http.mjs) 调上游并自驱多步工具循环。
   - 双通道统一进入 [lib/acp-events.mjs](./lib/acp-events.mjs) 归并事件、统计 TTFT / 真实 `tok/s` 并写入 [lib/session-store.mjs](./lib/session-store.mjs)，再经 SSE 推到前端 [public/dsh-turn-render.js](./public/dsh-turn-render.js) 与 [public/dsh-tools-ask.js](./public/dsh-tools-ask.js) 渲染（连续工具默认聚合，遇到进展汇报、问答、权限或回复正文等边界再收口）。

2. **MCP 协同、子代理、计划审批与蜂群流**
   - `agy` 与子代理通过 [ask-mcp.mjs](./ask-mcp.mjs) 及工具后钩子 [notify-nudge-hook.mjs](./notify-nudge-hook.mjs) 调用本地 `/_internal/*`（[lib/routes-sessions.mjs](./lib/routes-sessions.mjs)）：
     - 提问、计划审批与进展汇报：经 [lib/acp-events.mjs](./lib/acp-events.mjs) 实时推入前端停靠问答与计划审批区（[public/dsh-tools-ask.js](./public/dsh-tools-ask.js)）与进展卡（[public/dsh-turn-render.js](./public/dsh-turn-render.js)），同步更新左侧边栏待回答/待审批标签。
     - 独立派生子代理与蜂群协同：由 [lib/subagent-runtime.mjs](./lib/subagent-runtime.mjs) 与原生/通用蜂群调度执行，同步至主对话胶囊（[public/dsh-subagents.js](./public/dsh-subagents.js)）及右侧详情/蜂群看板（[public/dsh-right-panel.js](./public/dsh-right-panel.js)）。

3. **Gemini 网页弹窗与扩展协同流**
   - 顶栏开启居中弹窗（[public/dsh-gemini-browser.js](./public/dsh-gemini-browser.js)）→ 经 `/api/gemini/embed`（[lib/routes-browser.mjs](./lib/routes-browser.mjs)）和 `extensions/gemini-embed/` 通信（扩展负责解除嵌入限制并同步主题，弹窗开启期间暂停背景动效与额外轮询，关闭后保留 30 分钟缓存）。

---

## 六、跨端改动联动清单（防遗漏）

| 修改部位 | 必须同步检查的关联处 |
| --- | --- |
| **消息分组、工具聚合或回复元数据** | 同时核对 **实时推送渲染**（[public/dsh-turn-render.js](./public/dsh-turn-render.js)）与 **历史会话加载回放**（[public/dsh-sidebar.js](./public/dsh-sidebar.js)），确保实时与刷新后呈现完全一致。 |
| **原生工具与子代理/蜂群映射口径** | 后端事件分流（[lib/acp-events.mjs](./lib/acp-events.mjs)）与前端工具过滤（[public/dsh-tools-ask.js](./public/dsh-tools-ask.js)）需保持一致的 `kind` 判定，避免普通命令行输出被误识别为子代理或隐藏。 |
| **模型目录、思考档位或上下文上限** | 需同时核对目录解析（[lib/model-catalog.mjs](./lib/model-catalog.mjs)）、自定义渠道参数回退（[lib/custom-runtime.mjs](./lib/custom-runtime.mjs)）以及前端切换器（[public/dsh-composer.js](./public/dsh-composer.js)）。 |
| **前端 `.js` / `.css` 或脚本依赖顺序** | 同步更新 [public/dsh.html](./public/dsh.html) 里对应资源的 `?v=` 参数防旧缓存；无打包器构建时以该文件底部 `<script>` 顺序为准，并用 `npm run check`（[tests/smoke.mjs](./tests/smoke.mjs)）校验全局依赖。 |
| **Gemini 嵌入消息或外观变量** | 同步核对前端弹窗（[public/dsh-gemini-browser.js](./public/dsh-gemini-browser.js)）与浏览器扩展（`extensions/gemini-embed/`）的两端协议及样式。 |
| **模块增删、目录调整或主链路变更** | 同步核对并更新本索引（[MODULE_INDEX.md](./MODULE_INDEX.md)），确保职责说明、文件链接与联动清单不漂移。 |

### 修改后发布与生效规范

1. **同步检查模块索引**：每次完成功能、文件结构或主链路改动后，记得回看一次本索引（[MODULE_INDEX.md](./MODULE_INDEX.md)），如职责、路径或核心链路说明发生变化，请同步更新索引。
2. **回归与安全检查**：凡涉及代码修改，先跑通 `npm run check`（[tests/smoke.mjs](./tests/smoke.mjs)），并核对变更清单确认未夹带 `data/`、`logs/`、临时文件或明文凭据。
3. **及时推送远端**：每次更新确认无误后，及时提交并推送到远端主分支，避免本地与远端仓库长期脱节。
4. **如需重启，先问再执行**：仅文档或前端静态资源变更（强刷页面即可生效）无需触发重启；若改动涉及 [server.mjs](./server.mjs)、`lib/*.mjs`、[ask-mcp.mjs](./ask-mcp.mjs) 等需重启才能加载的新逻辑，推送后通过提问卡片询问用户，确认后再执行重启（若当前会话正运行在同一本地服务内，须由外部延迟数秒再执行，防止截断当前回复与会话落盘）。

