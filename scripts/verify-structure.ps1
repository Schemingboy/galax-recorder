<# v2 静态交付核验。真实采集与故障恢复须另跑浏览器测试，见 docs/MAINTAINING.md。 #>
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$Root = [IO.Path]::GetFullPath($Root)
$manifest = Get-Content -LiteralPath (Join-Path $Root 'extension/manifest.json') -Raw | ConvertFrom-Json
$failures = New-Object System.Collections.Generic.List[string]
$checks = 0
function Check([bool]$ok, [string]$label) { $script:checks++; if (-not $ok) { $script:failures.Add($label) } }
$required = @('README.md','docs/ARCHITECTURE.md','docs/FEATURES.md','extension/README.md','extension/INSTALL.md','extension/manifest.json','extension/background.js','extension/offscreen.html','extension/offscreen.js','extension/engine.js','extension/store.js','extension/exporter.js','extension/mp4.js','extension/popup.html','extension/popup.css','extension/popup.js','extension/recorder.html','extension/recorder.css','extension/recorder.js','extension/verify-file.js','extension/light.js','extension/moon.js','extension/moon-worker.js','extension/play-worker.js','extension/ui.js','extension/microphone.js','extension/microphone.html','extension/microphone.css','extension/microphone-settings.js')
$required += @('extension/i18n.js','extension/_locales/zh_CN/messages.json','extension/_locales/en/messages.json','extension/fonts/Allo.woff2','extension/fonts/OFL.txt')
foreach ($rel in $required) { Check (Test-Path -LiteralPath (Join-Path $Root $rel) -PathType Leaf) "missing: $rel" }
Check ($manifest.manifest_version -eq 3) 'MV3 required'
$package = Get-Content -LiteralPath (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
Check ($manifest.version -eq $package.version) 'manifest and package versions must match'
foreach ($rel in @('CHANGELOG.md','tests/browser-ui.mjs','tests/browser-helpers.mjs','LICENSE','package-lock.json','.prettierrc.json','.github/workflows/check.yml','tests/silence.test.mjs','tests/engine.test.mjs','tests/background.test.mjs','tests/mp4.test.mjs','tests/exporter.test.mjs','extension/sites.js','extension/silence.js','extension/wheel.js','docs/MAINTAINING.md')) {
    Check (Test-Path -LiteralPath (Join-Path $Root $rel) -PathType Leaf) "missing: $rel"
}
foreach ($size in @('16','32','48','128')) {
    $iconPath = $manifest.icons.$size
    Check ([bool]$iconPath) "missing manifest icon size: $size"
    if ($iconPath) { Check (Test-Path -LiteralPath (Join-Path $Root "extension/$iconPath") -PathType Leaf) "missing icon: $iconPath" }
}
Check ([bool]$manifest.action.default_icon.'16' -and [bool]$manifest.action.default_icon.'32') 'toolbar icons required'
Check ($manifest.minimum_chrome_version -eq '116') 'native offscreen capture needs Chromium 116+'
Check ($manifest.background.type -eq 'module') 'worker must be a module'
Check (-not $manifest.content_scripts) 'retired page injection must not be registered'
Check (-not $manifest.host_permissions) 'no persistent host permission expected'
foreach ($permission in @('activeTab','tabCapture','offscreen','downloads','storage','unlimitedStorage','power','notifications')) { Check ($manifest.permissions -contains $permission) "missing permission: $permission" }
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
