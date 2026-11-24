@echo off
title HezPDF Snap - Push Wrapper to GitHub
cd /d "%~dp0.."

echo Checking branch and protecting AI Studio files...
git checkout tauri-windows-wrapper
git checkout -- src public index.html 2>nul

echo.
echo Current wrapper changes:
git status -s .gemini src-tauri
echo.

set /p MSG="Enter a short note for this update (or press Enter for default): "
if "%MSG%"=="" set MSG=Update Tauri Windows wrapper

git add .gemini src-tauri
git commit -m "%MSG%"
git push origin tauri-windows-wrapper

echo.
echo Backup complete!
pause
