<# v2 静态交付核验。真实采集与故障恢复须另跑浏览器测试，见 docs/VERIFY.md。 #>
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$Root = [IO.Path]::GetFullPath($Root)
$manifest = Get-Content -LiteralPath (Join-Path $Root 'extension/manifest.json') -Raw | ConvertFrom-Json
$failures = New-Object System.Collections.Generic.List[string]
$checks = 0
function Check([bool]$ok, [string]$label) { $script:checks++; if (-not $ok) { $script:failures.Add($label) } }
$required = @('README.md','docs/ARCHITECTURE.md','docs/FEATURES.md','docs/VERIFY.md','extension/README.md','extension/INSTALL.md','extension/manifest.json','extension/background.js','extension/offscreen.html','extension/offscreen.js','extension/engine.js','extension/store.js','extension/exporter.js','extension/popup.html','extension/popup.css','extension/popup.js','extension/recorder.html','extension/recorder.css','extension/recorder.js','extension/verify-file.js','extension/ui.js','extension/microphone.js','extension/microphone.html','extension/microphone.css','extension/microphone-settings.js')
foreach ($rel in $required) { Check (Test-Path -LiteralPath (Join-Path $Root $rel) -PathType Leaf) "missing: $rel" }
Check ($manifest.manifest_version -eq 3) 'MV3 required'
Check ($manifest.version -eq '2.2.0') 'version must match v2 delivery'
Check ($manifest.minimum_chrome_version -eq '116') 'native offscreen capture needs Chromium 116+'
Check ($manifest.background.type -eq 'module') 'worker must be a module'
Check (-not $manifest.content_scripts) 'retired page injection must not be registered'
Check (-not $manifest.host_permissions) 'no persistent host permission expected'
foreach ($permission in @('activeTab','tabCapture','offscreen','downloads','storage','unlimitedStorage','power')) { Check ($manifest.permissions -contains $permission) "missing permission: $permission" }
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $Root 'extension') -Filter '*.js') {
    node --check $file.FullName
    Check ($LASTEXITCODE -eq 0) "syntax: $($file.Name)"
    $text = Get-Content -LiteralPath $file.FullName -Raw
    foreach ($match in [regex]::Matches($text, "from\s+'(\./[^']+)'")) { Check (Test-Path -LiteralPath (Join-Path $file.DirectoryName $match.Groups[1].Value)) "missing import: $($file.Name) -> $($match.Groups[1].Value)" }
}
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $Root 'extension') -Filter '*.html') {
    $text = Get-Content -LiteralPath $file.FullName -Raw
    foreach ($match in [regex]::Matches($text, '(?:src|href)="([^":]+\.(?:js|css))"')) { Check (Test-Path -LiteralPath (Join-Path $file.DirectoryName $match.Groups[1].Value)) "missing asset: $($file.Name)" }
}
$offscreen = Get-Content -LiteralPath (Join-Path $Root 'extension/offscreen.js') -Raw
Check ($offscreen -notmatch 'chrome\.downloads') 'offscreen cannot call downloads'
$ui = (Get-Content -LiteralPath (Join-Path $Root 'extension/popup.js') -Raw) + (Get-Content -LiteralPath (Join-Path $Root 'extension/recorder.js') -Raw)
Check ($ui -notmatch '\b(?:alert|confirm|prompt)\s*\(') 'UI must not use blocking dialogs'
if ($failures.Count) { $failures | ForEach-Object { Write-Output "FAIL $_" }; exit 1 }
Write-Output "PASS $checks static delivery checks (not a recording test)"
