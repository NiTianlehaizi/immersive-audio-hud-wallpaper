@echo off
setlocal
chcp 65001 >nul
echo ============================================================================
echo  foobar2000 foo_beefweb CORS 一键配置工具（免 Python 桥接直连壁纸）
echo ============================================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
"$candidates = @(Join-Path $env:APPDATA 'foobar2000-v2\beefweb', Join-Path $env:APPDATA 'foobar2000\beefweb');" ^
"$found = $candidates | Where-Object { Test-Path (Split-Path $_ -Parent) } | Select-Object -First 1;" ^
"if (-not $found) { Write-Host '[WARN] 未自动找到 %APPDATA%\foobar2000-v2 或 foobar2000 目录（如果你使用绿色便携版，请手动将以下内容写入便携版 profile\beefweb\config.json）：'; Write-Host '  {\"port\": 8880, \"allowRemote\": true, \"responseHeaders\": {\"Access-Control-Allow-Origin\": \"*\"}}'; exit 0 }" ^
"New-Item -ItemType Directory -Force -Path $found | Out-Null;" ^
"$cfgPath = Join-Path $found 'config.json';" ^
"$obj = @{};" ^
"if (Test-Path $cfgPath) { try { $raw = Get-Content $cfgPath -Raw -Encoding UTF8; $parsed = $raw | ConvertFrom-Json; foreach ($p in $parsed.PSObject.Properties) { $obj[$p.Name] = $p.Value } } catch {} }" ^
"if (-not $obj.ContainsKey('port')) { $obj['port'] = 8880 }" ^
"$obj['allowRemote'] = $true;" ^
"$hdr = @{};" ^
"if ($obj.ContainsKey('responseHeaders') -and $obj['responseHeaders']) { foreach ($p in $obj['responseHeaders'].PSObject.Properties) { $hdr[$p.Name] = $p.Value } }" ^
"$hdr['Access-Control-Allow-Origin'] = '*';" ^
"$hdr['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';" ^
"$hdr['Access-Control-Allow-Headers'] = 'Content-Type';" ^
"$obj['responseHeaders'] = $hdr;" ^
"$json = $obj | ConvertTo-Json -Depth 6;" ^
"[System.IO.File]::WriteAllText($cfgPath, $json, (New-Object System.Text.UTF8Encoding($false)));" ^
"Write-Host '[OK] 已写入 CORS 配置:' $cfgPath;" ^
"Write-Host '     请重启 foobar2000，并确认已安装 foo_beefweb 插件（默认端口 8880）。'"

echo.
pause
