@echo off
setlocal enabledelayedexpansion

REM Move to repo root (parent of src-tauri)
cd /d "%~dp0.."

REM 1. Ensure we are on tauri-windows-wrapper
git checkout tauri-windows-wrapper
if errorlevel 1 (
    echo ERROR: Could not switch to tauri-windows-wrapper branch.
    pause
    exit /b 1
)

echo.
echo [1/3] Pulling AI Studio updates from main...
git fetch origin main
git merge origin/main --no-edit
if errorlevel 1 (
    echo.
    echo ERROR: Merge conflict while pulling from main. Resolve it before pushing.
    pause
    exit /b 1
)

echo.
echo [2/3] Checking for local changes to back up...
git status -s
for /f %%i in ('git status --porcelain') do set "HAS_CHANGES=1"
if defined HAS_CHANGES (
    set /p "COMMIT_MSG=Commit message (press Enter for 'Sync & update wrapper'): "
    if "!COMMIT_MSG!"=="" set "COMMIT_MSG=Sync & update wrapper"
    git add -A
    git commit -m "!COMMIT_MSG!"
    if errorlevel 1 (
        echo ERROR: Git commit failed.
        pause
        exit /b 1
    )
) else (
    echo No uncommitted local changes.
)

git push
if errorlevel 1 (
    echo ERROR: Git push failed.
    pause
    exit /b 1
)
echo Branch synced and backed up to GitHub!

REM 3. Optional live release bump + tag
for /f "tokens=1,2 delims=|" %%a in ('powershell -NoProfile -Command "$j = Get-Content 'src-tauri\tauri.conf.json' -Raw | ConvertFrom-Json; $p = $j.version.Split('.'); $maj=[int]$p[0]; $min=[int]$p[1]; $pat=[int]$p[2] + 1; if($pat -gt 9){$pat=0; $min++}; if($min -gt 9){$min=0; $maj++}; Write-Output ($j.version + '|' + $maj + '.' + $min + '.' + $pat)"') do (
    set "CUR_VER=%%a"
    set "NEW_VER=%%b"
)

echo.
echo ==================================================
echo   [3/3] Publish Live Auto-Update?
echo   Current version: v%CUR_VER%  --^>  Next: v%NEW_VER%
echo ==================================================
set /p "PUBLISH=Publish v%NEW_VER% to all HezPDF installs? (Y/N) [N]: "
if /i not "%PUBLISH%"=="Y" (
    echo.
    echo Done! Backup complete (no live update published).
    pause
    exit /b 0
)

REM Update tauri.conf.json and ONLY the [package] version in Cargo.toml
powershell -NoProfile -Command ^
    "$conf = Get-Content 'src-tauri\tauri.conf.json' -Raw; $conf = [regex]::Replace($conf, '\"version\"\s*:\s*\"[^\"]+\"', '\"version\": \"%NEW_VER%\"', 1); Set-Content 'src-tauri\tauri.conf.json' $conf -NoNewline;" ^
    "$cargo = Get-Content 'src-tauri\Cargo.toml' -Raw; $cargo = [regex]::Replace($cargo, '(?m)^version\s*=\s*\"[^\"]+\"', 'version = \"%NEW_VER%\"', 1); Set-Content 'src-tauri\Cargo.toml' $cargo -NoNewline;"

if errorlevel 1 (
    echo ERROR: Failed to update version files.
    pause
    exit /b 1
)

git add src-tauri/tauri.conf.json src-tauri/Cargo.toml
git commit -m "Release v%NEW_VER%"
git push
git tag v%NEW_VER%
git push origin v%NEW_VER%
if errorlevel 1 (
    echo ERROR: Failed to push release tag v%NEW_VER%.
    pause
    exit /b 1
)

echo.
echo Done! GitHub Actions is now building HezPDF v%NEW_VER%.
echo.
pause