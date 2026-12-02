@echo off
title HezPDF Snap - Build Windows Installer
cd /d "%~dp0.."
echo Building standalone Windows NSIS installer...
call npx tauri build
echo.
for %%F in ("src-tauri\target\release\bundle\nsis\*-setup.exe") do (
    echo Copying installer to src-tauri\target\release\bundle\HezSnap-Installer.exe...
    copy /y "%%~F" "src-tauri\target\release\bundle\HezSnap-Installer.exe"
)
echo Build finished! Opening bundle output folder...
if exist "src-tauri\target\release\bundle" explorer "src-tauri\target\release\bundle"
echo Creating portable ZIP...
set "PORTABLE_DIR=src-tauri\target\release\HezPDF-Portable"
if exist "%PORTABLE_DIR%" rmdir /s /q "%PORTABLE_DIR%"
mkdir "%PORTABLE_DIR%"
copy /y "src-tauri\target\release\hezpdf-snap.exe" "%PORTABLE_DIR%\"
if exist "src-tauri\target\release\WebView2Loader.dll" copy /y "src-tauri\target\release\WebView2Loader.dll" "%PORTABLE_DIR%\"
if exist "src-tauri\target\release\pdfium.dll" copy /y "src-tauri\target\release\pdfium.dll" "%PORTABLE_DIR%\"
powershell -NoProfile -Command "Compress-Archive -Path '%PORTABLE_DIR%\*' -DestinationPath 'src-tauri\target\release\HezPDF-Portable.zip' -Force"
pause
