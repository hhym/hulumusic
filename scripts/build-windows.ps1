# 葫芦音乐 · 一键出包（Windows）
#
# 用法（在仓库任意目录执行都行）：
#   pwsh scripts/build-windows.ps1                # 全流程：前端 → page.html → 测试 → exe → zip → SHA256
#   pwsh scripts/build-windows.ps1 -SkipTests     # 赶时间时跳过 go vet / go test
#   pwsh scripts/build-windows.ps1 -NoZip         # 只要 exe
#   pwsh scripts/build-windows.ps1 -OutDir D:\out # 指定产物目录（默认仓库上一级）
#
# 这个脚本替掉以前手工的六步：改版本号 → tsc → vite build → build-page.py →
# go build → zip。版本号只认 qianqian/settings.go 一处，界面那边的 BUILD_TAG
# 由 go test 的版本不变量把关，对不上直接失败。

[CmdletBinding()]
param(
    [switch]$SkipTests,
    [switch]$NoZip,
    [string]$OutDir
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Root = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Split-Path -Parent $Root }
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "`n[失败] $msg" -ForegroundColor Red; exit 1 }

# ---- 1. 版本号：只从 settings.go 读 ----
$settingsPath = Join-Path $Root 'qianqian\settings.go'
$m = Select-String -LiteralPath $settingsPath -Pattern 'const appVersion\s*=\s*"([^"]+)"'
if (-not $m) { Fail "在 qianqian/settings.go 里找不到 appVersion" }
$Version = $m.Matches[0].Groups[1].Value
Step "版本 $Version"

# ---- 2. 前端 ----
$WebDir = Join-Path $Root 'web'
if (-not (Test-Path -LiteralPath (Join-Path $WebDir 'node_modules'))) {
    Step '安装前端依赖（首次会慢）'
    Push-Location $WebDir; try { npm ci } finally { Pop-Location }
}

Step '类型检查 tsc --noEmit'
Push-Location $WebDir
try {
    & npx tsc --noEmit
    if ($LASTEXITCODE -ne 0) { Fail 'tsc 未通过' }

    Step '打包前端 vite build'
    & npx vite build
    if ($LASTEXITCODE -ne 0) { Fail 'vite build 未通过' }
} finally { Pop-Location }

# ---- 3. 拼回 page.html ----
Step '生成 qianqian/page.html'
& python (Join-Path $Root 'scripts\build-page.py')
if ($LASTEXITCODE -ne 0) { Fail 'build-page.py 未通过' }

# ---- 4. Go 检查 ----
if (-not $SkipTests) {
    Step 'go vet'
    Push-Location $Root; try { & go vet ./... ; if ($LASTEXITCODE -ne 0) { Fail 'go vet 有输出' } } finally { Pop-Location }

    Step 'go test（含版本不变量）'
    Push-Location $Root
    try {
        & go test ./qianqian/
        if ($LASTEXITCODE -ne 0) { Fail 'go test 未通过（版本号漂移会在这里被拦住）' }
    } finally { Pop-Location }
}

# ---- 5. 编译 exe ----
$ExeName = "葫芦音乐-$Version-win64.exe"
$ExePath = Join-Path $OutDir $ExeName
Step "编译 $ExeName"
$env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
Push-Location $Root
try {
    & go build -trimpath -ldflags '-H windowsgui -s -w' -o $ExePath .
    if ($LASTEXITCODE -ne 0) { Fail 'go build 未通过' }
} finally { Pop-Location }

if (-not (Test-Path -LiteralPath $ExePath)) { Fail "没生成 $ExePath" }
$exeSize = [math]::Round((Get-Item -LiteralPath $ExePath).Length / 1MB, 2)
Write-Host "    $ExeName  $exeSize MB" -ForegroundColor Green

# ---- 6. zip + 校验 ----
$ZipPath = Join-Path $OutDir "葫芦音乐-$Version-win64.zip"
if (-not $NoZip) {
    Step '压 zip'
    if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
    Compress-Archive -LiteralPath $ExePath -DestinationPath $ZipPath -CompressionLevel Optimal
    $zipSize = [math]::Round((Get-Item -LiteralPath $ZipPath).Length / 1MB, 2)
    Write-Host "    $(Split-Path -Leaf $ZipPath)  $zipSize MB" -ForegroundColor Green
}

Step '写 SHA256SUMS.txt'
$lines = @()
foreach ($f in @($ExePath, $ZipPath)) {
    if (Test-Path -LiteralPath $f) {
        $h = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower()
        $lines += "$h  $(Split-Path -Leaf $f)"
    }
}
$sumPath = Join-Path $OutDir 'SHA256SUMS.txt'
$lines | Set-Content -LiteralPath $sumPath -Encoding utf8NoBOM
$lines | ForEach-Object { Write-Host "    $_" }

Write-Host "`n完成：$OutDir" -ForegroundColor Green
Write-Host "记得 git add -A && git commit && git push origin main" -ForegroundColor DarkGray