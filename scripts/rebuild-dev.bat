@echo off
setlocal
chcp 65001 >nul

cd /d "%~dp0.."

echo [HotPaste] Stopping running HotPaste-dev process (if any)...
powershell -NoProfile -Command "Get-Process HotPaste-dev -ErrorAction SilentlyContinue | Stop-Process -Force"

echo [HotPaste] Rebuilding debug HotPaste-dev.exe (with embedded frontend)...
call npx tauri build --debug --no-bundle --config src-tauri/tauri.conf.dev.json -- --bin HotPaste-dev
if errorlevel 1 (
    echo.
    echo [HotPaste] ERROR: Build failed!
    if /I not "%~1"=="--no-pause" pause
    exit /b 1
)

echo.
echo [HotPaste] Done!
echo Output: "%CD%\src-tauri\target\debug\HotPaste-dev.exe"

if /I not "%~1"=="--no-pause" pause
exit /b 0
