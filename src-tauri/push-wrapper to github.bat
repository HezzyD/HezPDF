@echo off
title HezPDF Snap - Push Wrapper to GitHub
cd /d "%~dp0.."

echo Checking branch and protecting AI Studio files...
git checkout tauri-windows-wrapper
if errorlevel 1 (
    echo Failed to switch to tauri-windows-wrapper.
    pause
    exit /b 1
)
git checkout -- src public index.html 2>nul

echo.
echo Current wrapper changes:
git status -s -- .gemini .github src-tauri package.json package-lock.json
echo.

set /p MSG="Enter a short note for this update (or press Enter for default): "
if "%MSG%"=="" set MSG=Update Tauri Windows wrapper

if exist ".gemini" git add .gemini
if exist ".github" git add .github
git add src-tauri
if exist "package.json" git add package.json
if exist "package-lock.json" git add package-lock.json

git commit -m "%MSG%"
git push origin tauri-windows-wrapper
if errorlevel 1 (
    echo.
    echo Push failed! Check the error above.
    pause
    exit /b 1
)

echo.
echo Backup complete!
pause