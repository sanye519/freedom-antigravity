---
name: gitee-repo
description: 按需访问用户的 Gitee 仓库、分支、文件、Issue、PR 与私人仓库克隆；仅在用户明确涉及 Gitee 仓库操作时使用，凭据全程托管在本地服务端，不进入模型上下文。
---

# Gitee 仓库按需技能

当用户需要查看或操作自己的 Gitee 仓库（列出仓库、读取远程目录/文件、查/建/评 Issue 与 PR、或克隆私有仓库到本地）时，**不要索要或猜测密码/令牌**，直接通过随附的本地代理脚本调用即可（令牌由服务端加密保存并在发出请求时注入）。

脚本路径：同目录下的 `scripts/gitee-cli.mjs`（请使用绝对路径调用，例如将本 `SKILL.md` 路径末尾替换为 `scripts/gitee-cli.mjs`）。
> 若终端默认沙箱限制访问 `127.0.0.1` 本地代理或外部 `node` 可执行文件而报 `Access is denied` / `EPERM` / `ECONNREFUSED`，请按沙箱规则对 `gitee-cli.mjs` 命令开启 `BypassSandbox: true`。

## 常用命令

1. **检查绑定状态与当前账号**
   - `node "<skillDir>/scripts/gitee-cli.mjs" status`
   - `node "<skillDir>/scripts/gitee-cli.mjs" me`
   *(若返回未配置令牌，提示用户到工作台「设置 -> 账户 -> Gitee 仓库令牌」填写并验证后即可使用。)*

2. **列出或搜索仓库**
   - `node "<skillDir>/scripts/gitee-cli.mjs" repos`
   - `node "<skillDir>/scripts/gitee-cli.mjs" repos --q 关键词`
   - `node "<skillDir>/scripts/gitee-cli.mjs" repo owner/repo`
   - `node "<skillDir>/scripts/gitee-cli.mjs" branches owner/repo`

3. **无需克隆直接查看远程目录或文件**
   - `node "<skillDir>/scripts/gitee-cli.mjs" tree owner/repo [子路径] [--ref 分支名]`
   - `node "<skillDir>/scripts/gitee-cli.mjs" file owner/repo 文件路径 [--ref 分支名]`

4. **Issue 与 Pull Request**
   - `node "<skillDir>/scripts/gitee-cli.mjs" issues owner/repo [--state open]`
   - `node "<skillDir>/scripts/gitee-cli.mjs" create-issue owner/repo --title "标题" --body "说明"`
   - `node "<skillDir>/scripts/gitee-cli.mjs" comment-issue owner/repo 编号 --body "评论内容"`
   - `node "<skillDir>/scripts/gitee-cli.mjs" prs owner/repo [--state open]`
   - `node "<skillDir>/scripts/gitee-cli.mjs" pr owner/repo 编号`
   - `node "<skillDir>/scripts/gitee-cli.mjs" create-pr owner/repo --title "标题" --head 源分支 --base 目标分支 --body "说明"`
   - `node "<skillDir>/scripts/gitee-cli.mjs" comment-pr owner/repo 编号 --body "评论内容"`

5. **克隆私人仓库到本地（不写入明文凭据到 `.git/config`）**
   - `node "<skillDir>/scripts/gitee-cli.mjs" clone owner/repo [--dir 目标目录] [--branch 分支] [--add-workspace]`

6. **其他 Gitee v5 接口**
   - `node "<skillDir>/scripts/gitee-cli.mjs" api GET /repos/owner/repo/releases`
   - `node "<skillDir>/scripts/gitee-cli.mjs" api POST /repos/owner/repo/releases --json '{"tag_name":"v1.0.0",...}'`
