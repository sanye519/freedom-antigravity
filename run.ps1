# AgyAcp 启动器 —— 计划任务或命令行调用
$ErrorActionPreference = 'Continue'
$mutex = New-Object System.Threading.Mutex($false, 'Local\AgyAcpSupervisor')
if (-not $mutex.WaitOne(0)) { exit 0 }
foreach ($k in @('https_proxy', 'http_proxy', 'no_proxy', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY')) {
    try { [System.Environment]::SetEnvironmentVariable($k, $null, 'Process') } catch { }
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
    $node = $nodeCmd.Source
} else {
    $wbVersions = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'
    $latest = Get-ChildItem $wbVersions -Directory -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
    if ($latest) { $node = Join-Path $latest.FullName 'node.exe' }
}
if (-not $node -or -not (Test-Path $node)) {
    throw 'node.exe not found in PATH or ~/.workbuddy/binaries/node/versions'
}

$dir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$port = if ($env:AGY_ACP_PORT) { [int]$env:AGY_ACP_PORT } else { 7791 }
Set-Location $dir

$logDir = Join-Path $dir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd'
$outLog = Join-Path $logDir "stdout-$stamp.log"
$errLog = Join-Path $logDir "stderr-$stamp.log"

$owners = (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).OwningProcess
foreach ($procId in ($owners | Select-Object -Unique)) {
    "$(Get-Date -Format s) killing stale pid=$procId on $port" | Out-File $outLog -Append -Encoding utf8
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
}

# 自守护：每 5 秒检查端口，未监听就拉起 node；快速连续失败时逐步拉长间隔
$fail = 0
$child = $null
$childStart = Get-Date
while ($true) {
    $listening = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listening) {
        Start-Sleep -Seconds 5
        continue
    }

    $stamp = Get-Date -Format 'yyyy-MM-dd'
    $outLog = Join-Path $logDir "stdout-$stamp.log"
    $errLog = Join-Path $logDir "stderr-$stamp.log"
    $supLog = Join-Path $logDir "supervisor-$stamp.log"

    if ($child) {
        $ran = [int]((Get-Date) - $childStart).TotalSeconds
        if ($child.HasExited) {
            "$(Get-Date -Format s) node exited code=$($child.ExitCode) after=${ran}s" | Out-File $supLog -Append -Encoding utf8
        } else {
            "$(Get-Date -Format s) node not listening, killing pid=$($child.Id) after=${ran}s" | Out-File $supLog -Append -Encoding utf8
            Stop-Process -Id $child.Id -Force -ErrorAction SilentlyContinue
        }
        if ($ran -ge 60) { $fail = 0 } else { $fail++ }
    }

    "$(Get-Date -Format s) starting node (fail=$fail)" | Out-File $supLog -Append -Encoding utf8
    $childStart = Get-Date
    $child = Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory $dir `
        -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru

    # 最多等 60 秒让端口就绪
    $ok = $false
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { $ok = $true; break }
        if ($child.HasExited) { break }
    }
    if (-not $ok) {
        $wait = @(3, 10, 30, 60)[[Math]::Min($fail, 3)]
        Start-Sleep -Seconds $wait
    } else {
        $fail = 0
    }
}

