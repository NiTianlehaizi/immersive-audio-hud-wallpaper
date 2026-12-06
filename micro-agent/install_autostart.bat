@echo off
setlocal
chcp 65001 >nul
set "EXE=%~dp0hud-media-keys.exe"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LNK=%STARTUP%\ImmersiveHudMediaKeys.lnk"

if not exist "%EXE%" (
    echo [ERROR] hud-media-keys.exe not found! Run build.bat first or download from GitHub Releases.
    pause
    exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%LNK%'); $s.TargetPath = '%EXE%'; $s.WorkingDirectory = '%~dp0'; $s.Description = 'Immersive HUD Native Audio Micro-Engine (127.0.0.1:28766)'; $s.Save()"
if errorlevel 1 (
    echo [ERROR] Failed to create startup shortcut.
    pause
    exit /b 1
)

start "" "%EXE%"
echo.
echo [OK] 已注册零黑窗开机自启并立即启动 82 KB 原生 C 音频微引擎！
echo     程序路径: %EXE%
echo     监听地址: http://127.0.0.1:28766  (WASAPI 60Hz DSP + 离线整曲/CUE 解析 + 播控与选字体)
echo     卸载自启: 双击 micro-agent\uninstall_autostart.bat
echo.
pause
