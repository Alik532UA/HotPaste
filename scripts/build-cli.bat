@echo off
setlocal
chcp 65001 >nul

cd /d "%~dp0..\src-tauri"

echo [HotPaste] Building hotpaste-cli.exe (debug)...
cargo build --bin hotpaste-cli
if errorlevel 1 (
    echo.
    echo [HotPaste] ERROR: Build failed!
    if /I not "%~1"=="--no-pause" pause
    exit /b 1
)

echo.
echo [HotPaste] Done!
echo Output: "%CD%\target\debug\hotpaste-cli.exe"

if /I not "%~1"=="--no-pause" pause
exit /b 0
