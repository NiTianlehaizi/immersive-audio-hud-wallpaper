@echo off
chcp 65001 >nul
setlocal
set "EXE=%~dp0hud-media-keys.exe"
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ImmersiveHudMediaKeys.lnk"

if exist "%EXE%" (
    "%EXE%" --stop >nul 2>&1
)
if exist "%LNK%" (
    del /f /q "%LNK%"
    echo [OK] 已移除开机自启快捷方式。
) else (
    echo [INFO] 未发现已安装的开机自启快捷方式。
)
echo [OK] 原生音频微引擎已停止。
pause
