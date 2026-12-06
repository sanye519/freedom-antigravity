# Gemini 内嵌扩展

用于在 Freedom Antigravity 中央的快捷弹窗里直接显示 Gemini 官网。页面内容来自 Google，不使用截图、远程视频或远程操控通道。

## 手动安装

1. 用 Edge 或 Chrome 打开扩展管理页。
2. 开启“开发人员模式”。
3. 选择“加载解压缩的扩展”，选择本目录。
4. 刷新工作台页面，点击右上角 Gemini 图标，或按 `Shift+T`，在中央弹窗中使用。再按一次快捷键、再点图标、点弹窗外空白处或按 Esc 都能关闭。按 `Shift+E` 开关输入框上方状态胶囊中的额度面板。Gemini 内嵌页会跟随 CLI 的明暗主题，并精简与对话无关的入口。扩展默认监听本地 `7791` 端口，如修改了 `AGY_ACP_PORT` 或需要通过自有反向代理域名访问，可在 `manifest.json`、`background.js` 与 `content.js` 中同步补充对应地址。

Gemini 使用当前浏览器里的 Google 登录状态，不会强迫使用 CLI 的授权账号。CLI 的模型授权与 Gemini 官网登录是两回事；如果当前浏览器尚未登录，请先在该浏览器完成一次 Google / Gemini 登录，再回到 CLI 使用内嵌页面。

扩展会自动为工作台与 Gemini 设置第三方 Cookie 例外。如果 Edge 中仍显示“登录”，请打开 `edge://settings/privacy/trackingPreventionExceptions`，点击“添加站点”，加入当前工作台域名（例如 `https://your-domain.example.com`），然后刷新工作台。这是一项一次性的浏览器设置。
