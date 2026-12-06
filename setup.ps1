<#
.SYNOPSIS
    Freedom Antigravity Windows 一键环境初始化脚本
.DESCRIPTION
    检查 Node.js (>= 20)、安装依赖、生成 .env（不覆盖已有配置），并可选运行轻量冒烟检查。
    注意：可选 MCP 插件与外部 Skills（presets/）不会强制打包或安装，按需在设置中心启用即可。
#>
param(
    [switch]$Check,
    [switch]$Start
)

$ErrorActionPreference = 'Stop'
$RootDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
Set-Location $RootDir

Write-Host ''
Write-Host '============================================' -ForegroundColor Cyan
Write-Host '  Freedom Antigravity — Windows 一键配置' -ForegroundColor Cyan
Write-Host '============================================' -ForegroundColor Cyan
Write-Host ''

function Resolve-NodeExe {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'nodejs\current\node.exe'),
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    return $null
}

$nodeExe = Resolve-NodeExe
if (-not $nodeExe) {
    Write-Host '[X] 未检测到 Node.js（需要 >= 20.0.0）。' -ForegroundColor Red
    Write-Host '    推荐安装方式：' -ForegroundColor Yellow
    Write-Host '      winget install OpenJS.NodeJS.LTS' -ForegroundColor White
    Write-Host '    安装完成后重新打开终端并再次运行 .\setup.ps1。' -ForegroundColor Yellow
    exit 1
}

$nodeVerRaw = (& $nodeExe -v).Trim()
$nodeMajor = 0
if ($nodeVerRaw -match '^v(\d+)') { $nodeMajor = [int]$Matches[1] }
if ($nodeMajor -lt 20) {
    Write-Host "[X] 当前 Node.js 版本为 $nodeVerRaw，最低要求 v20.0.0。" -ForegroundColor Red
    Write-Host '    请先升级 Node.js LTS 后再运行 .\setup.ps1。' -ForegroundColor Yellow
    exit 1
}
Write-Host "[OK] Node.js $nodeVerRaw ($nodeExe)" -ForegroundColor Green

$nodeDir = Split-Path $nodeExe -Parent
$npmCmd = Join-Path $nodeDir 'npm.cmd'
if (-not (Test-Path $npmCmd)) {
    $npmFound = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($npmFound) { $npmCmd = $npmFound.Source } else { $npmCmd = 'npm' }
}

Write-Host '[..] 正在安装 npm 依赖（仅核心运行时，不强制安装外部插件与 Skills）...' -ForegroundColor Cyan
& $npmCmd install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
    Write-Host '[X] npm install 失败，请检查网络或代理设置后重试。' -ForegroundColor Red
    exit $LASTEXITCODE
}
Write-Host '[OK] npm 依赖安装完成' -ForegroundColor Green

$envFile = Join-Path $RootDir '.env'
$envExample = Join-Path $RootDir '.env.example'
if (-not (Test-Path $envFile) -and (Test-Path $envExample)) {
    Copy-Item -Path $envExample -Destination $envFile
    Write-Host '[OK] 已从 .env.example 生成默认 .env（可根据需要调整端口/代理/口令）' -ForegroundColor Green
} elseif (Test-Path $envFile) {
    Write-Host '[OK] 检测到已有 .env，保留现有本机配置' -ForegroundColor Green
}

$agyCmd = Get-Command agy -ErrorAction SilentlyContinue
if ($agyCmd) {
    Write-Host "[OK] 检测到 Antigravity CLI: $($agyCmd.Source)" -ForegroundColor Green
} else {
    Write-Host '[!] 未在 PATH 中检测到 agy CLI。' -ForegroundColor Yellow
    Write-Host '    若仅使用自定义供应商 API（OpenAI / Anthropic / Gemini 等），可直接启动无需 agy；' -ForegroundColor DarkGray
    Write-Host '    若需调用官方 Antigravity 内核，请先安装 Antigravity CLI 或在 .env 中设置 AGY_EXE。' -ForegroundColor DarkGray
}

if ($Check) {
    Write-Host '[..] 正在运行轻量结构与接口冒烟检查 (npm run check)...' -ForegroundColor Cyan
    & $npmCmd run check
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[X] 冒烟检查未通过，请查看上方输出。' -ForegroundColor Red
        exit $LASTEXITCODE
    }
    Write-Host '[OK] 轻量冒烟检查通过' -ForegroundColor Green
}

Write-Host ''
Write-Host '初始化完成！常用启动方式：' -ForegroundColor Green
Write-Host '  直接启动：      npm start' -ForegroundColor White
Write-Host '  带自守护启动：  .\run.ps1' -ForegroundColor White
Write-Host '  桌面工作台：    http://127.0.0.1:7791/' -ForegroundColor Cyan
Write-Host '  独立手机 PWA：  http://127.0.0.1:7791/m' -ForegroundColor Cyan
Write-Host ''
Write-Host '提示：可选 MCP 插件与外部 Skills（presets/ 目录）均保持解耦按需配置，启动后可在「设置 -> 插件/Skills」按需启用。' -ForegroundColor DarkGray
Write-Host ''

if ($Start) {
    Write-Host '[..] 正在启动 Freedom Antigravity...' -ForegroundColor Cyan
    & $nodeExe --env-file=.env server.mjs
}
