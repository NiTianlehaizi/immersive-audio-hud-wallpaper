@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul

set "SRC=%~dp0wallpaper\dist"
if not exist "%SRC%\index.html" (
    echo [ERROR] "%SRC%\index.html" not found. Run "pnpm --dir wallpaper build" first.
    pause
    exit /b 1
)

set "WE_ROOT="

REM 1. Auto-detect Steam installation path from Windows Registry
for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\Valve\Steam" /v SteamPath 2^>nul ^| find /i "SteamPath"') do (
    set "STEAM_DIR=%%B"
    set "STEAM_DIR=!STEAM_DIR:/=\!"
    if exist "!STEAM_DIR!\steamapps\common\wallpaper_engine" (
        set "WE_ROOT=!STEAM_DIR!\steamapps\common\wallpaper_engine"
    )
)

REM 2. Fallback: probe common SteamLibrary locations across drives
if not defined WE_ROOT (
    for %%P in (
        "C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine"
        "C:\SteamLibrary\steamapps\common\wallpaper_engine"
        "D:\Steam\steamapps\common\wallpaper_engine"
        "D:\SteamLibrary\steamapps\common\wallpaper_engine"
        "E:\Steam\steamapps\common\wallpaper_engine"
        "E:\SteamLibrary\steamapps\common\wallpaper_engine"
        "F:\SteamLibrary\steamapps\common\wallpaper_engine"
    ) do (
        if not defined WE_ROOT if exist "%%~P" set "WE_ROOT=%%~P"
    )
)

REM 3. Prompt user if still not found
if not defined WE_ROOT (
    echo Could not auto-detect Wallpaper Engine installation directory.
    set /p "WE_ROOT=Enter your wallpaper_engine folder path (e.g. D:\SteamLibrary\steamapps\common\wallpaper_engine): "
    set "WE_ROOT=!WE_ROOT:"=!"
)

if not exist "!WE_ROOT!" (
    echo [ERROR] Directory does not exist: "!WE_ROOT!"
    pause
    exit /b 1
)

set "DEST=!WE_ROOT!\projects\myprojects\immersive-audio-hud"
echo Syncing Wallpaper Engine Web Wallpaper to:
echo   !DEST!
if not exist "!DEST!" mkdir "!DEST!"
xcopy "%SRC%\*" "!DEST!\" /E /Y /I >nul
if errorlevel 1 (
    echo [ERROR] Copy failed. If Wallpaper Engine is under Program Files, try running as Administrator.
    pause
    exit /b 1
)

echo.
echo [OK] Installed successfully!
echo Open Wallpaper Engine -^> Installed -^> "Hi-Fi 音频可视化面板 · 3D频谱 / 结像 / 歌词 [Paper]"
echo Optional: Run "micro-agent\hud-media-keys.exe" (or "micro-agent\install_autostart.bat") for 60Hz WASAPI + offline DR/LUFS/BPM/waveform telemetry.
pause
