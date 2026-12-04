@echo off
title HezPDF Snap - Dev Mode
cd /d "%~dp0.."

:loop
echo.
echo Starting HezPDF Snap desktop app in dev mode...
call npx tauri dev
echo.
echo HezPDF Snap exited.
choice /c RQ /n /m "Press [R] to restart HezPDF or [Q] to quit: "
if errorlevel 2 goto end
if errorlevel 1 goto loop

:end