@echo off
setlocal enabledelayedexpansion

REM Move to repo root (parent of src-tauri)
cd /d "%~dp0.."

REM 1. Verify we are on the wrapper branch
for /f "delims=" %%b in ('git rev-parse --abbrev-ref HEAD') do set "BRANCH=%%b"
if /i not "%BRANCH%"=="tauri-windows-wrapper" (
    echo ERROR: You are on branch "%BRANCH%", not "tauri-windows-wrapper".
    echo Switch branches first so you do not tag the wrong branch.
    pause
    exit /b 1
)

REM 2. Read current version from tauri.conf.json and calculate next version (rollover at 9)
for /f "tokens=1,2 delims=|" %%a in ('powershell -NoProfile -Command "$j = Get-Content 'src-tauri\tauri.conf.json' -Raw | ConvertFrom-Json; $p = $j.version.Split('.'); $maj=[int]$p[0]; $min=[int]$p[1]; $pat=[int]$p[2] + 1; if($pat -gt 9){$pat=0; $min++}; if($min -gt 9){$min=0; $maj++}; Write-Output ($j.version + '|' + $maj + '.' + $min + '.' + $pat)"') do (
    set "CUR_VER=%%a"
    set "NEW_VER=%%b"
)

if "%NEW_VER%"=="" (
    echo ERROR: Could not read version from src-tauri\tauri.conf.json.
    pause
    exit /b 1
)

echo.
echo ==================================================
echo   Push Updates to HezPDF Installs
echo ==================================================
echo   Branch:          %BRANCH%
echo   Current version: v%CUR_VER%
echo   New version:     v%NEW_VER%
echo ==================================================
echo.
set /p "CONFIRM=Publish v%NEW_VER% to all HezPDF installs? (Y/N): "
if /i not "%CONFIRM%"=="Y" (
    echo Cancelled. No files were changed.
    pause
    exit /b 0
)

REM 3. Update tauri.conf.json and ONLY the [package] version in Cargo.toml
powershell -NoProfile -Command ^
    "$conf = Get-Content 'src-tauri\tauri.conf.json' -Raw; $conf = [regex]::Replace($conf, '\"version\"\s*:\s*\"[^\"]+\"', '\"version\": \"%NEW_VER%\"', 1); Set-Content 'src-tauri\tauri.conf.json' $conf -NoNewline;" ^
    "$cargo = Get-Content 'src-tauri\Cargo.toml' -Raw; $cargo = [regex]::Replace($cargo, '(?m)^version\s*=\s*\"[^\"]+\"', 'version = \"%NEW_VER%\"', 1); Set-Content 'src-tauri\Cargo.toml' $cargo -NoNewline;"

if errorlevel 1 (
    echo ERROR: Failed to update version files.
    pause
    exit /b 1
)

REM 4. Commit, push branch, create tag, and push tag
git add -A
git commit -m "Release v%NEW_VER%"
if errorlevel 1 (
    echo ERROR: Git commit failed.
    pause
    exit /b 1
)

git push
if errorlevel 1 (
    echo ERROR: Git push failed.
    pause
    exit /b 1
)

git tag v%NEW_VER%
git push origin v%NEW_VER%
if errorlevel 1 (
    echo ERROR: Pushing tag v%NEW_VER% failed.
    pause
    exit /b 1
)

echo.
echo Done! GitHub Actions is now building HezPDF v%NEW_VER%.
echo Check the Actions tab on GitHub to confirm it turns green.
echo.
pause