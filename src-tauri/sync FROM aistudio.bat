@echo off
title HezPDF Snap - Sync from AI Studio
cd /d "%~dp0.."
echo Switching to tauri-windows-wrapper branch and pulling AI Studio updates from main...
git checkout tauri-windows-wrapper
git pull origin main
echo.
echo Sync complete! If package.json changed in AI Studio, run: npm install --legacy-peer-deps
pause
