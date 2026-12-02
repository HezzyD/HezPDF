@echo off
title HezPDF Snap - Build Windows Installer
cd /d "%~dp0.."

echo Building standalone Windows NSIS installer (unsigned local test build)...
echo {"bundle":{"createUpdaterArtifacts":false}} > "%TEMP%\tauri-local-nosign.json"
call npx tauri build --config "%TEMP%\tauri-local-nosign.json"
set "BUILD_EXIT=%ERRORLEVEL%"
del /q "%TEMP%\tauri-local-nosign.json" 2>nul
if not "%BUILD_EXIT%"=="0" (
    echo.
    echo Build failed! Stopping before packaging.
    pause
    exit /b 1
)

echo.
for %%F in ("src-tauri\target\release\bundle\nsis\*-setup.exe") do (
    echo Copying installer to src-tauri\target\release\bundle\HezSnap-Installer.exe...
    copy /y "%%~F" "src-tauri\target\release\bundle\HezSnap-Installer.exe" >nul
)

echo Creating portable ZIP...
set "PORTABLE_DIR=src-tauri\target\release\HezPDF-Portable"
if exist "%PORTABLE_DIR%" rmdir /s /q "%PORTABLE_DIR%"
mkdir "%PORTABLE_DIR%"

copy /y "src-tauri\target\release\hezpdf-snap.exe" "%PORTABLE_DIR%\" >nul
if exist "src-tauri\target\release\WebView2Loader.dll" copy /y "src-tauri\target\release\WebView2Loader.dll" "%PORTABLE_DIR%\" >nul
if exist "src-tauri\resources\pdfium.dll" (
    copy /y "src-tauri\resources\pdfium.dll" "%PORTABLE_DIR%\" >nul
) else if exist "src-tauri\target\release\pdfium.dll" (
    copy /y "src-tauri\target\release\pdfium.dll" "%PORTABLE_DIR%\" >nul
)

powershell -NoProfile -Command "Compress-Archive -Path '%PORTABLE_DIR%\*' -DestinationPath 'src-tauri\target\release\HezPDF-Portable.zip' -Force"

echo.
echo Build finished!
echo   Installer: src-tauri\target\release\bundle\HezSnap-Installer.exe
echo   Portable:  src-tauri\target\release\HezPDF-Portable.zip
pause