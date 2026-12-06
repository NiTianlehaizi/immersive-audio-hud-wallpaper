@echo off
setlocal
cd /d "%~dp0"
if exist hud-media-keys.exe (
    hud-media-keys.exe --stop >nul 2>&1
    timeout /t 1 /nobreak >nul
)
gcc -O2 -s -mwindows -Wall -Wextra -o hud-media-keys.exe hud_media_keys.c dsp_wasapi.c track_analyzer.c -lws2_32 -luser32 -lcomdlg32 -lole32 -luuid -lwinmm -lm -static-libgcc
if errorlevel 1 (
    echo [ERROR] Build failed. Ensure MinGW-w64 gcc is on PATH.
    exit /b 1
)
echo [OK] Built hud-media-keys.exe
dir hud-media-keys.exe
