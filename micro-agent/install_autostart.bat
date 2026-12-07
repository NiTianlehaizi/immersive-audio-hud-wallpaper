@echo off
chcp 65001 >nul
setlocal
set "WORKDIR=%~dp0"
set "EXE=%~dp0hud-media-keys.exe"
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ImmersiveHudMediaKeys.lnk"

if not exist "%EXE%" (
    echo [ERROR] 未找到 hud-media-keys.exe！
    echo         请先将压缩包完整解压到普通文件夹，再双击运行 install_autostart.bat。
    echo         （不要直接在压缩包预览窗口内双击运行；源码用户请先运行 build.bat 编译。）
    pause
    exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($env:LNK); $s.TargetPath = $env:EXE; $s.WorkingDirectory = $env:WORKDIR; $s.Description = 'Immersive HUD Native Audio Micro-Engine (127.0.0.1:28766)'; $s.Save()"
if errorlevel 1 (
    echo [ERROR] 创建开机自启快捷方式失败。
    pause
    exit /b 1
)

start "" "%EXE%"
echo.
echo [OK] 已注册零黑窗开机自启并立即启动 82 KB 原生 C 音频微引擎！
echo     程序路径: %EXE%
echo     监听地址: http://127.0.0.1:28766  (WASAPI 60Hz DSP + 离线整曲/CUE 解析 + 播控与选字体)
echo     卸载自启: 双击同目录 uninstall_autostart.bat
echo.
pause
