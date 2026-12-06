# Freedom Antigravity

> **语言 / Language**: 简体中文（当前） · [English](./README.en.md)

<p align="center">
  <img src="./docs/images/01-welcome-living-dark.webp" alt="Freedom Antigravity 暗黑动态画布与极简工作台" width="860" />
</p>

## 产品 Sense 与定位

**Freedom Antigravity** 是围绕高频率、长周期编码协作打磨的 **Google Antigravity CLI（`agy`）本地 ACP 网关与桌面 / 手机 PWA 工作台**（代码地图见 [MODULE_INDEX.md](./MODULE_INDEX.md)）。

- **技术底座**：以官方 `agy` 为原生执行内核，同时内置自驱多步工具循环的自定义渠道引擎，无缝承接 DeepSeek、Kimi Code、MiniMax 及任意 OpenAI / Anthropic / Gemini 协议供应商；界面骨骼借鉴 **Kimi Code** 的克制规范，性能观测与多任务协同吸收了 **DeepSeek Harness** 与 **WorkBuddy** 的思路，视听氛围灵感来自《地狱边境》《风之旅人》与 2017 版 Soul（极简黑白双主题 + Web Audio 原生声景 + Canvas 动态画布）。
- **轻量自检而非重型测试套**：因为本质上是服务高频个人工作流的定制平台，我们刻意没有去构建重型全链路 UI 自动化测试体系（每次微调跑全套测试既耗时又浪费大量上下文与 Token），只保留几十秒跑完的核心冒烟检查（`npm run check`）。

> **为什么敢删繁就简**：在 Agent 本身必然承载高密度信息与功能的前提下，任何功能、任何需求、任何信息条目、任何交互细节，都必须被仔细考量其存在的必要性。正是基于这一出发点，我们果断舍弃了许多“为了拿满分而拿满分”的东西——比如夸张冗余的视觉特效、重型全链路测试体系，以及各种灵机一动看起来很棒、但实际上使用频率极低的功能，**而把更多的思考与注意力放在高频次功能、交互与信息整合上**。

---

## 一、信息整合与降噪展示

长任务里随随便便就会冒出几十条读写与命令日志，不收敛就会直接淹没正文。工作台把**信息整合与降噪**做成了一等架构：

- **过程自动归纳**：连续的文件读取、检索、编辑与命令行运行自动折叠为一行可展开的 **「工作过程」** 摘要，只在遇到阶段汇报、提问或正式回复时自然收口。
- **阶段汇报时间线融合（`notify_user`）**：任务执行中实时弹出当前判断；回合结束后，同一轮的多次汇报自动合并成自上而下的**紫色阶段时间线卡片**，一目了然回溯每一步结论与依据。
- **总结与改动同卡切换**：任务收尾卡片把「阶段性汇报总结」与「本轮改动文件清单 / Diff 预览」放在同一张卡片的标签页里，不用满屏上下翻找改了哪里。
- **精确用时与真实速度标明**：每步和每轮均标注真实首字延迟（`TTFT`）、按实际 `outputTokens` 算出的 **`tok/s`** 与**本轮任务总耗时徽标**，点开即看毫秒级分段耗时。
- **不打断停靠决策 + 2 轮轻量切片**：提问（`ask_user`）与只读计划审批（`exit_plan_mode`）独立停靠在输入框上方 `#askDock`；长历史默认仅挂载最近 2 轮，回翻旧记录 10 分钟无点击自动折叠回收。

<p align="center">
  <img src="./docs/images/02-main-conversation-flow.webp" alt="信息整合与降噪：思考翻译、工作过程聚合、阶段汇报时间线与耗时遥测" width="840" />
</p>

---

## 二、全格式文档 / 表格 / Markdown 在线预览与原地编辑

把看文档、改配置、修表格直接做进工作台，不用反复下载上传或切去别的软件：

- **工作区 Markdown 分栏预览与自动保存**：右侧工作台直接浏览项目文件树，点开 `.md` 支持 **预览 / 编辑 / 宽屏左右分栏实时渲染** 切换并防抖自动写回硬盘；对话正文里出现的本地文件路径链接也可以直接点击唤起编辑器。
- **Excel / CSV / TSV 表格在线原地改单元格**：基于后端原生工作簿解析，直接在线渲染多 Sheet 表格，点选单元格修改后**排队原子写回原文件**（临时文件写完原子替换，不破坏原有其他 Sheet 和结构），并在本地记忆你上次停留在哪个 Sheet 与滚动条位置。
- **Word（`.docx`）段落与表格原地修改**：支持在线展开正文段落与表格内容并直接写回内部文档结构，改完即保存。
- **更多常用文件直达与选区联动**：支持 PDF 在线预览、ZIP 压缩包目录窥视、全屏图片查看与直接涂鸦标注、最大 200MB 流式上传，以及本机资源管理器截图/文件 `Ctrl+C / Ctrl+V` 直贴；在右侧文件预览、文档弹窗或对话正文中划选任意片段，可**自动附带文件路径与行号**一键引用到主对话 / 侧边快问，或直接触发本机离线翻译（含 Gitee Issue / PR 等英文内容）。

<p align="center">
  <img src="./docs/images/03-right-panel-markdown-split.webp" alt="右侧工作台：工作区文件预览与 Markdown 实时渲染编辑" width="840" />
</p>

---

## 三、会话列表打通机制与核心工作流

### 1. 会话列表与上下文的四层打通
- **双通道统一收口管理**：无论会话运行的是官方 `agy` 内核，还是 DeepSeek / Kimi Code / MiniMax 等第三方 API，全部统一归入同一个左侧工作区列表（自动按目录归组、支持多选合并迁移、全局置顶排序、归档与分支分叉 `Fork`）。
- **同一条会话内跨渠道无感桥接**：在一条会话中途从第三方 API 切回官方 `agy`（或反向切换）时，网关会自动抽取并桥接中途跨模型产生的上下文回合，无缝接续同一条任务线，不用重开新会话。
- **桌面端与手机端实时同步列表**：桌面主界面（`/`）与独立手机端 PWA（`/m`）共用一套后端存储与实时状态推送，置顶顺序、运行完成、`待回答 / 待审批` 标签跨端毫秒同步。
- **跨会话记忆互通（`read_session` + Side Chat）**：内置 MCP 工具支持按会话 ID 读取其他历史会话（含已归档会话），可在设置中随时开关（默认开启）；在输入框粘贴会话 ID 时会自动浮现**目标会话即时预览胶囊**（未开启时提示并支持一键启用）；右侧 **Side Chat** 也可带着当前会话切片旁路快问，不污染主线上下文。

### 2. 高频协同与降噪特色一览
- **独立轻量手机端 PWA（`/m`）**：专为 iPhone / Android 竖屏单手触控定制，支持「添加到主屏幕」全屏运行与双指缩放；采用统一底部抽屉输入与确认交互，保留底部 5 标签直达（对话 / 文件 / 浏览器画面 / 智能体与蜂群 / Side Chat），支持长按会话进行置顶、重命名、分叉、归档、导出 Markdown 与删除，并与桌面端同步跨会话开关、离线翻译引擎和字号设置。
- **内嵌 Gemini 网页版双额度（`Shift + T`）**：配套 `extensions/gemini-embed/` 扩展直接在弹窗打开真正的 Gemini 网页版，独立复用浏览器登录态与 `agy` 额度叠加不抢占，后台静默预加载 + 30 分钟保活缓存，秒开秒关。
- **上下文透视 + 全渠道自动额度账本（`Shift + E`）**：按模型真实窗口展示上下文成分占比并支持一键压缩；每添加一个自定义模型供应商即自动生成对应额度/用量页签，支持 **Google Antigravity、Kimi Code、MiniMax（Coding Plan / M-Plan）、DeepSeek、OpenRouter** 实时额度或余额拉取，未开放查询接口的供应商自动归集本机 Token 消耗（同模型各思考档位与子代理自动合并去重）。
- **极简浏览器实时画面 + 子代理与蜂群**：AI 操控浏览器时右侧自适应分辨率投屏并带绿/红运行灯，回合结束自动收起（手动关掉后本轮不再强弹）；支持跨渠道派发实时可见的前后台子代理卡片并在蜂群看板直接插话指挥，Plan Mode 只读保护同步约束所有子代理。
- **边缘空间、自由定制与跟手快捷键**：左右侧栏支持在设置中自由切换**自动隐藏（悬停贴边呼出）或常驻显示**（常驻收起时顶栏保留一键展开按钮）；左侧栏支持置顶区/工作区上下调高与左右自由缩窄（自动切紧凑图标栏不乱版），右侧栏同样支持无级拉宽；**输入框上方状态条**支持在设置中或直接**右键状态条**快速开关步骤、轮次、速度、子代理、额度等字段。内置 IME 防误触热键（`Alt + B` / `Alt + R` 左右侧栏、`Shift + W` 侧边聊天、`Alt + T` 无冷却极速切纯白/纯黑、`Shift + ↑/↓` 调输入框透光度、`Shift + +/-` 调背景浓度、`Shift + R` 隐显输入框、`Shift + T` 内嵌 Gemini、`Shift + E` 额度账本、`Shift + [/]` 与双击 `1–9` 秒切置顶会话、`Alt + Enter` 运行中插队 Steer、两段式 `Ctrl + F` 会话/页面双层搜索）。

<p align="center">
  <img src="./docs/images/04-context-breakdown.webp" alt="上下文成分透视浮窗" width="420" />
  <img src="./docs/images/05-token-ledger.webp" alt="全渠道额度与分模型 Token 账本" width="420" />
</p>

<details>
<summary>展开查看：交互状态流与性能防卡顿工程要点</summary>

- **防 `agy update` 还原无用内置 Skill**：运行 `node tools/agy-update.mjs` 自动完成解锁、更新 CLI、清理膨胀内置目录并重新加锁，防止无用 Skill 占满上下文。
- **首字延迟优化**：工作区 `agy` 进程池复用 + 备用会话槽位预热 + 上游 TLS 建连预热 + 每 6 轮规则精简注入 + `chrome-devtools --slim`（仅暴露 3 个工具，相比全量省约 96% 上下文体积）。
- **长对话防卡与断流续跑**：索引与会话分片落盘，支持服务端重启后中断回合自动续跑；打开会话默认仅挂载最近 2 轮 DOM，上方按需加载更早历史；不阻塞用户，排队条实时出现支持拖拽调序和跨会话防串台撤回。

</details>

---

## 四、跨平台一键安装与使用（Windows + macOS / Linux）

前置要求：**Node.js >= 20.0.0**（零打包步骤，克隆即跑）。

> **插件与外部 Skills 为何不打包进一键安装**：可选 MCP 服务端和自定义 Skills 模板均保留在 `presets/` 目录，由你在启动后进入 **设置 → 插件/Skills** 按需勾选。一键脚本只负责核心依赖、生成 `.env` 模板与基础自检，保证开箱轻量干净、不污染模型上下文。

- **Windows（PowerShell）**：
  ```powershell
  git clone https://github.com/sanye519/freedom-antigravity.git
  cd freedom-antigravity
  .\setup.ps1 -Check     # 检查 Node、装核心依赖、生成 .env 并跑轻量自检
  npm start              # 或运行 .\run.ps1 开启单实例自守护常驻
  ```
- **macOS / Linux（Bash）**：
  ```bash
  git clone https://github.com/sanye519/freedom-antigravity.git
  cd freedom-antigravity
  chmod +x setup.sh run.sh
  ./setup.sh --check     # 检查 Node、装核心依赖、生成 .env 并跑轻量自检
  npm start              # 或运行 ./run.sh --daemon 后台守护启动
  ```

启动后访问桌面工作台 `http://127.0.0.1:7791/`，手机或平板访问 **`http://127.0.0.1:7791/m`**。

### 可选组件与本机离线翻译方案
- **执行内核**：推荐安装 Google Antigravity CLI（`agy`）；**不装 `agy` 也能用**，在 **设置 → 模型供应商** 填 DeepSeek / Kimi Code / MiniMax / OpenAI / Anthropic / Gemini API Key 即可跑全套工具链与工作台。
- **全站离线翻译（思考过程 + 文档 / 对话划词，双引擎 + 线上免费备选提醒）**：
  1. **混元 `Hunyuan-MT-7B`（本机高质量）**：将 GGUF 模型与 `llama-server`（Windows 为 `.exe`，Mac/Linux 无后缀）放入 `~/.agy-translation-lab/` 自动按需拉起。
  2. **Argos Translate（本机纯 CPU 轻量）**：`pip install argostranslate` 并下载 `en -> zh` 语言包即可在设置中切换启用。
  3. **第 3 个线上免费候选提醒（仅说明）**：为防止代码思考链外传，工作台只内置上述两种本机离线方案；若硬件跑不动混元且思考内容**不含密钥或敏感代码**，可自行考虑 **MyMemory**（免绑卡匿名每日约 5,000 字符 / 带邮箱参数约 50,000 字符）、**Google AI Studio（Gemini Flash 免费层）** 或 **SiliconFlow（免费模型额度）** 作为外部轻量替代。
- **可选浏览器扩展与工具**：在 Chrome/Edge 开发者模式加载 `extensions/gemini-embed` 启用 `Shift + T` 弹窗；在设置中按 [presets/mcp-servers.example.json](./presets/mcp-servers.example.json) 启用 `chrome-devtools` 并可用 `node tools/browser-mcp-mode.mjs slim` 切换精简模式。

---

## 五、远程访问、安全边界与开源协议

- **推荐用 Tailscale（零公网暴露）**：主机保持监听 `127.0.0.1:7791`，运行 `tailscale serve --bg 7791` 后手机即可直接访问独立 `/m` 入口（若用 Nginx/Caddy/Cloudflare 对公网反代，**务必开启口令/入口鉴权、禁用 SSE 缓冲并放开 210MB 上传上限**）。
- **权限与隐私边界**：API Key、OAuth 令牌、口令哈希与会话记录全部存在被 `.gitignore` 排除的本地 `data/` 与 `logs/` 中（Windows 进一步用 DPAPI + AES-256-GCM 封印）；剪贴板文件直读、原生选目录等宿主机桥接能力严格锁定仅 `127.0.0.1` 本机可调。
- **开源协议**：MIT，详见 [LICENSE](./LICENSE)；常用环境变量说明见 [.env.example](./.env.example)。

---

## 六、我们为什么要这么干

Google 官方的 Antigravity，虽然顶着「反重力」的名字，但因闭源限制与日渐笨重的交互体验，早已先被自身体量带来的「重力」压垮。

我们选择在官方 CLI 内核之上，把所有的交互逻辑、信息流整理与高频小工具彻底推倒自建，不是为了多造一个套壳界面，而是想找回「反重力」原本该有的样子——轻量、克制、顺手、由开发者自己掌控。

这也是项目名字前面加上「自由（Freedom）」二字的由来：**如无自由，无谈反重力。**
