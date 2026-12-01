@echo off
title HezPDF Snap - Sync from AI Studio
cd /d "%~dp0.."
echo Switching to tauri-windows-wrapper branch and pulling AI Studio updates from main...
git checkout tauri-windows-wrapper
if errorlevel 1 (
    echo Failed to switch to tauri-windows-wrapper.
    pause
    exit /b 1
)
git pull --no-edit --autostash origin main
if errorlevel 1 (
    echo Pull hit a conflict that needs manual attention.
    pause
    exit /b 1
)
echo.
echo Sync complete! If package.json changed in AI Studio, run: npm install --legacy-peer-deps
pause