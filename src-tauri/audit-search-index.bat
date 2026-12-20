@echo off
setlocal
title HezPDF-Snap — Search Index Audit
set "BAT_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = (Get-Content -LiteralPath '%~f0' -Raw) -split '(?m)^:PS_START\r?$'; if ($p.Count -gt 1) { Invoke-Expression $p[1] }"
exit /b

:PS_START
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $env:BAT_DIR '..')).Path
$cmdSearchPath = Join-Path $repoRoot 'src\utils\commandSearch.ts'
$appPath = Join-Path $repoRoot 'src\App.tsx'
$componentsDir = Join-Path $repoRoot 'src\components'

if (-not (Test-Path $cmdSearchPath) -or -not (Test-Path $appPath)) {
    Write-Host "ERROR: Could not find src\utils\commandSearch.ts or src\App.tsx under $repoRoot" -ForegroundColor Red
    [void](Read-Host "`nPress Enter to close")
    return
}

function Normalize-Text([string]$s) {
    $s = $s -replace '&amp;', '&' -replace '&apos;', "'" -replace '&quot;', '"'
    $s = $s.ToLowerInvariant()
    $s = $s -replace '[^a-z0-9\s]+', ' '
    $s = ($s -replace '\s+', ' ').Trim()
    return $s
}

$stopWords = @(
    'the','and','for','with','from','that','this','when','into','your','mode','show','hide',
    'open','close','file','files','pdf','use','using','only','all','new','set','per','more',
    'less','than','each','auto','default','current','active','selected','toggle','enable','disable'
)

# 1. Collect indexed entries (title + keywords) from commandSearch.ts and App.tsx
$indexedEntries = New-Object System.Collections.Generic.List[string]

function Extract-CommandBlocks([string]$text) {
    $titleMatches = [regex]::Matches($text, 'title:\s*([^\r\n]+)')
    foreach ($tm in $titleMatches) {
        $lineVal = $tm.Groups[1].Value
        $quotedParts = [regex]::Matches($lineVal, '[''"]([^''"]+)[''"]')
        if ($quotedParts.Count -eq 0) { continue }

        $titleJoined = (($quotedParts | ForEach-Object { $_.Groups[1].Value }) -join ' ')
        $start = $tm.Index
        $len = [Math]::Min(750, $text.Length - $start)
        $chunk = $text.Substring($start, $len)

        $kw = ''
        $kwMatch = [regex]::Match($chunk, 'keywords:\s*\[([^\]]*)\]', 'Singleline')
        if ($kwMatch.Success) {
            $kw = ($kwMatch.Groups[1].Value -replace '[''"]', ' ')
        }
        $norm = Normalize-Text "$titleJoined $kw"
        if ($norm.Length -ge 3) {
            $indexedEntries.Add($norm)
        }
    }
}

$cmdSearchText = Get-Content -LiteralPath $cmdSearchPath -Raw
Extract-CommandBlocks $cmdSearchText

$appText = Get-Content -LiteralPath $appPath -Raw
$cpStart = $appText.IndexOf('const commandPaletteItems')
if ($cpStart -ge 0) {
    $sliceLen = [Math]::Min(150000, $appText.Length - $cpStart)
    $cpSlice = $appText.Substring($cpStart, $sliceLen)
    $cpEndMatch = [regex]::Match($cpSlice, '(?m)^\s*\},\s*\[')
    if ($cpEndMatch.Success) {
        $cpSlice = $cpSlice.Substring(0, $cpEndMatch.Index)
    }
    Extract-CommandBlocks $cpSlice
}

# 2. Scan modal & ribbon components for visible labels / headings
$ignoreExact = @(
    'cancel','close','apply','reset','done','back','next','previous','save','delete','remove',
    'edit','copy','paste','clear','none','default','custom','auto','enabled','disabled','loading',
    'search','preview','page','pages','width','height','size','color','opacity','style','name',
    'value','label','type','status','notes','info','warning','error','confirm','yes','no','ok',
    'options','settings','general','advanced','tools','actions','view','help','about','more',
    'select','select all','deselect all','all pages','current page','page range','custom range',
    'dismiss','recommended','other','ctrl','untitled','armed','live preview'
)

$ignorePrefixRegex = '^(Resize |Dismiss |Close |Previous |Next |Zoom in |Zoom out |Scroll ribbon )'

$targetFiles = Get-ChildItem -Path $componentsDir -Filter '*.tsx' | Where-Object {
    $_.Name -ne 'CommandPaletteModal.tsx' -and (
        $_.Name -like '*Modal.tsx' -or
        $_.Name -in @('ModalsAndDrawers.tsx', 'RibbonToolbar.tsx', 'PageQueueWidget.tsx', 'PagesFloatingPanel.tsx')
    )
} | Sort-Object Name

$patterns = @(
    'label="([^"{}<>]{4,50})"',
    '<h[1-4][^>]*>\s*([^<>{}\r\n]{4,55}?)\s*</h[1-4]>',
    '<(?:label|legend)[^>]*>\s*([^<>{}\r\n]{4,55}?)\s*</(?:label|legend)>',
    '<span[^>]*font-(?:semibold|medium|bold)[^>]*>\s*([^<>{}\r\n]{4,55}?)\s*</span>'
)

function Is-Indexed([string]$candidate) {
    $norm = Normalize-Text $candidate
    if ($norm.Length -lt 4) { return $true }

    foreach ($entry in $indexedEntries) {
        if ($entry.Contains($norm)) { return $true }
    }

    $words = @($norm -split ' ' | Where-Object { $_.Length -ge 4 -and $stopWords -notcontains $_ } | Select-Object -Unique)
    if ($words.Count -eq 0) { return $true }

    foreach ($entry in $indexedEntries) {
        $hits = 0
        foreach ($w in $words) {
            if ($entry.Contains($w)) { $hits++ }
        }
        if ($words.Count -eq 1 -and $hits -eq 1) { return $true }
        if ($words.Count -ge 2 -and ($hits / $words.Count) -ge 0.65) { return $true }
    }
    return $false
}

$reportLines = New-Object System.Collections.Generic.List[string]
$promptItems = New-Object System.Collections.Generic.List[string]

function Emit-Line([string]$text, [string]$color = 'Gray') {
    Write-Host $text -ForegroundColor $color
    $reportLines.Add($text)
}

Emit-Line "============================================================" 'Cyan'
Emit-Line " HezPDF-Snap Command Palette Coverage Audit" 'Cyan'
Emit-Line " Repo: $repoRoot" 'DarkGray'
Emit-Line " Indexed command/setting entries found: $($indexedEntries.Count)" 'Green'
Emit-Line "============================================================" 'Cyan'
Emit-Line ""

$totalUnindexed = 0

foreach ($file in $targetFiles) {
    $content = Get-Content -LiteralPath $file.FullName -Raw
    $seen = @{}
    $missing = New-Object System.Collections.Generic.List[object]

    foreach ($pat in $patterns) {
        $matches = [regex]::Matches($content, $pat)
        foreach ($m in $matches) {
            $raw = ($m.Groups[1].Value -replace '&amp;', '&' -replace '&apos;', "'" -replace '&quot;', '"').Trim()
            if ($raw -match '[{}=]|://|^\d+[%a-z]*$' -or $raw -notmatch '[A-Za-z]{3,}') { continue }
            if ($raw -match $ignorePrefixRegex) { continue }

            $norm = Normalize-Text $raw
            if ($norm.Length -lt 4 -or $ignoreExact -contains $norm) { continue }
            if ($seen.ContainsKey($norm)) { continue }
            $seen[$norm] = $true

            if (-not (Is-Indexed $raw)) {
                $prefix = $content.Substring(0, $m.Index)
                $lineNum = 1 + ($prefix.Length - $prefix.Replace("`n", "").Length)
                $missing.Add([pscustomobject]@{ Line = $lineNum; Label = $raw })
            }
        }
    }

    if ($missing.Count -gt 0) {
        $totalUnindexed += $missing.Count
        Emit-Line "$($file.Name) ($($missing.Count) potentially unindexed)" 'Yellow'
        $promptItems.Add("### $($file.Name)")
        foreach ($item in ($missing | Sort-Object Line)) {
            Emit-Line ("  L{0,-6} {1}" -f $item.Line, $item.Label) 'Gray'
            $promptItems.Add("- L$($item.Line): $($item.Label)")
        }
        Emit-Line ""
        $promptItems.Add("")
    }
}

Emit-Line "------------------------------------------------------------" 'DarkGray'
Emit-Line "Total potentially unindexed UI labels: $totalUnindexed" $(if ($totalUnindexed -eq 0) { 'Green' } else { 'Yellow' })

$rawReportText = ($reportLines -join "`r`n")
$aiPromptText = @(
    "Review the potentially unindexed UI labels below from HezPDF-Snap and add any genuinely useful missing features/settings to the Command Palette index in `src/utils/commandSearch.ts` and `src/App.tsx` (`commandPaletteItems`) (do NOT touch `src-tauri/`).",
    "",
    "- Skip minor UI chrome, helper text, or duplicates already covered under another name.",
    "- For each real feature/setting added, include clear `title`, `location` breadcrumb, natural `keywords`, `run()`, and `locate()` (with `data-search-target` + `spotlightUiTarget` where appropriate).",
    "- Verify with `npx tsc --noEmit` (zero errors).",
    "",
    ($promptItems -join "`r`n")
) -join "`r`n"

Write-Host ""
Write-Host "Actions: [P] Copy AI Studio prompt   [R] Copy raw report   [Enter] Close" -ForegroundColor Cyan

while ($true) {
    $choice = (Read-Host "Choose (P / R / Enter)").Trim().ToUpperInvariant()
    if ($choice -eq '') {
        break
    } elseif ($choice -eq 'P') {
        Set-Clipboard -Value $aiPromptText
        Write-Host "Copied ready-to-paste AI Studio prompt to clipboard." -ForegroundColor Green
    } elseif ($choice -eq 'R') {
        Set-Clipboard -Value $rawReportText
        Write-Host "Copied raw audit report to clipboard." -ForegroundColor Green
    } else {
        Write-Host "Press P, R, or Enter to close." -ForegroundColor DarkYellow
    }
}
