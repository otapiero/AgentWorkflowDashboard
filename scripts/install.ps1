# Mission Control installer.
#
# Seeds the install root (%USERPROFILE%\.mission-control) with the phase
# scripts, then points you at `mc init` for the per-repository part. Nothing is
# ever written into a project checkout. Prompt templates are not installed:
# Mission Control reads them from assets\prompts in this checkout.
#
# Safe to re-run: scripts are refreshed every time; no config is touched.

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $repoRoot 'assets'

$mcRoot = if ($env:MC_ROOT) { $env:MC_ROOT } else { Join-Path $env:USERPROFILE '.mission-control' }
Write-Host ""
Write-Host "Mission Control installer" -ForegroundColor Green
Write-Host "  root:     $mcRoot"
Write-Host ""

foreach ($dir in @($mcRoot, (Join-Path $mcRoot 'scripts'), (Join-Path $mcRoot 'projects'))) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

# --- phase scripts -------------------------------------------------------
Get-ChildItem (Join-Path $assets 'scripts') -Filter *.ps1 | ForEach-Object {
    Copy-Item $_.FullName (Join-Path $mcRoot 'scripts') -Force
    Write-Host "  script   $($_.Name)" -ForegroundColor DarkGray
}

# --- retired command copies ----------------------------------------------
# Earlier installs copied the prompt templates into ~/.claude/commands, where
# Claude Code lists them in every session. Mission Control no longer reads
# them there, so remove the copies, matched by name only.
$claudeCommands = Join-Path $env:USERPROFILE '.claude\commands'
Get-ChildItem (Join-Path $assets 'prompts') -Filter *.md | ForEach-Object {
    $retired = Join-Path $claudeCommands $_.Name
    if (Test-Path $retired) {
        Remove-Item $retired -Force
        Write-Host "  removed  $retired" -ForegroundColor DarkGray
    }
}

# --- sanity checks -------------------------------------------------------
Write-Host ""
$problems = @()

foreach ($tool in @('git', 'gh', 'wt', 'pwsh')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        $problems += "$tool was not found on PATH"
    }
}

gh auth status 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { $problems += 'gh is not authenticated (run: gh auth login)' }

# T3 Code is optional: the t3 launcher needs it, wt and vscode do not.
$t3Runtime = Join-Path $env:USERPROFILE '.t3\userdata\server-runtime.json'
if (Test-Path $t3Runtime) {
    Write-Host "  ok: T3 Code state found at $t3Runtime"
    $t3Credential = Join-Path $mcRoot 't3-credential'
    $t3Token = Join-Path $mcRoot 't3-token.json'
    $t3LocalAuth = Join-Path $mcRoot 't3-local-auth'
    if (-not (Test-Path $t3LocalAuth) -and -not (Test-Path $t3Credential) -and -not (Test-Path $t3Token)) {
        Write-Host "  note: to enable automatic authentication for local T3, run:"
        Write-Host "        npm run mc -- t3-auth local"
    }
}
else {
    Write-Host "  note: T3 Code not detected. The 'wt' and 'vscode' launchers work without it."
}

if ($problems.Count -eq 0) {
    Write-Host "All checks passed." -ForegroundColor Green
}
else {
    Write-Host "Check the following:" -ForegroundColor Yellow
    $problems | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
}

Write-Host ""
if (-not (Get-ChildItem (Join-Path $mcRoot 'projects') -Directory -ErrorAction SilentlyContinue)) {
    Write-Host "Next: add your project's checkout, then start Mission Control." -ForegroundColor Green
    Write-Host '  npm run mc -- init "C:\src\widgets"' -ForegroundColor Green
    Write-Host "  npm start" -ForegroundColor Green
}
else {
    Write-Host "Next: npm start" -ForegroundColor Green
}
Write-Host ""
