@echo off
title HezPDF Snap - Build Windows Installer
cd /d "%~dp0.."
echo Building standalone Windows .exe and .msi installer...
call npx tauri build
echo.
echo Build finished! Opening bundle output folder...
if exist "src-tauri\target\release\bundle" explorer "src-tauri\target\release\bundle"
pause
