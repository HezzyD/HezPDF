@echo off
title HezPDF Snap - Dev Mode
cd /d "%~dp0.."
echo Starting HezPDF Snap desktop app in dev mode...
call npx tauri dev
pause
