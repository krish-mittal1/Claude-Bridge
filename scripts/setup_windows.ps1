#Requires -Version 5.1
<#
.SYNOPSIS
  One-click Windows setup for Claude Bridge (proxy + Ollama model + optional VSIX).

.PARAMETER SkipOllama
  Do not pull the default Ollama model.

.PARAMETER SkipExtension
  Do not npm install / package the VS Code extension.

.PARAMETER Start
  Launch the Claude proxy when setup succeeds.

.PARAMETER Model
  Ollama model to pull (default: qwen2.5-coder:3b).
#>
param(
    [switch]$SkipOllama,
    [switch]$SkipExtension,
    [switch]$Start,
    [string]$Model = "qwen2.5-coder:3b"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Write-Step([string]$msg) {
    Write-Host ""
    Write-Host "==> $msg" -ForegroundColor Cyan
}

function Write-Ok([string]$msg) {
    Write-Host "  OK  $msg" -ForegroundColor Green
}

function Write-Warn([string]$msg) {
    Write-Host "  !!  $msg" -ForegroundColor Yellow
}

function Write-Fail([string]$msg) {
    Write-Host "  XX  $msg" -ForegroundColor Red
}

function Find-Python {
    $candidates = @()
    foreach ($cmd in @("py", "python", "python3")) {
        $exe = Get-Command $cmd -ErrorAction SilentlyContinue
        if ($exe) { $candidates += $exe.Source }
    }
    # Prefer py -3.11 / -3.12 launcher
    $py = Get-Command py -ErrorAction SilentlyContinue
    if ($py) {
        foreach ($ver in @("-3.12", "-3.11", "-3")) {
            try {
                $out = & py $ver -c "import sys; print(sys.executable)" 2>$null
                if ($LASTEXITCODE -eq 0 -and $out) { return $out.Trim() }
            } catch { }
        }
    }
    foreach ($c in $candidates) {
        try {
            $ver = & $c -c "import sys; print('{}.{}'.format(sys.version_info[0], sys.version_info[1]))" 2>$null
            if ($ver -match '^3\.(1[1-9]|[2-9]\d)') { return $c }
        } catch { }
    }
    return $null
}

$failed = $false

Write-Host ""
Write-Host "Claude Bridge setup" -ForegroundColor White
Write-Host "Repo: $Root"
Write-Host "Model: $Model"

# ── .env ─────────────────────────────────────────────────────────────────────
Write-Step "Config (.env)"
$envPath = Join-Path $Root ".env"
$envExample = Join-Path $Root ".env.example"
if (-not (Test-Path $envPath)) {
    if (Test-Path $envExample) {
        Copy-Item $envExample $envPath
        Write-Ok "Created .env from .env.example"
    } else {
        Write-Warn ".env.example missing — skip"
    }
} else {
    Write-Ok ".env already present"
}

# ── Python venv + deps ───────────────────────────────────────────────────────
Write-Step "Python environment (venv311)"
$venvPython = Join-Path $Root "venv311\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    $python = Find-Python
    if (-not $python) {
        Write-Fail "Python 3.11+ not found. Install from https://www.python.org/downloads/ (check 'Add to PATH')."
        $failed = $true
    } else {
        Write-Host "  Using: $python"
        & $python -m venv (Join-Path $Root "venv311")
        if (-not (Test-Path $venvPython)) {
            Write-Fail "Failed to create venv311"
            $failed = $true
        } else {
            Write-Ok "Created venv311"
        }
    }
} else {
    Write-Ok "venv311 already exists"
}

if (Test-Path $venvPython) {
    Write-Step "Install Python packages"
    & $venvPython -m pip install --upgrade pip | Out-Host
    & $venvPython -m pip install -r (Join-Path $Root "requirements.txt")
    if ($LASTEXITCODE -ne 0) {
        Write-Fail "pip install failed"
        $failed = $true
    } else {
        Write-Ok "requirements.txt installed"
    }

    Write-Step "Install Playwright Chromium"
    & $venvPython -m playwright install chromium
    if ($LASTEXITCODE -ne 0) {
        Write-Fail "playwright install chromium failed"
        $failed = $true
    } else {
        Write-Ok "Chromium ready"
    }
}

# ── Ollama ───────────────────────────────────────────────────────────────────
if (-not $SkipOllama) {
    Write-Step "Ollama model ($Model)"
    $ollama = Get-Command ollama -ErrorAction SilentlyContinue
    if (-not $ollama) {
        Write-Warn "Ollama not in PATH. Install from https://ollama.com then re-run Setup.bat"
        Write-Warn "Or manually: ollama pull $Model"
    } else {
        # Ensure daemon is up (Windows app often already running)
        try {
            $null = & ollama list 2>$null
        } catch { }
        Write-Host "  Pulling $Model (may take several minutes)…"
        & ollama pull $Model
        if ($LASTEXITCODE -ne 0) {
            Write-Fail "ollama pull failed"
            $failed = $true
        } else {
            Write-Ok "$Model available"
        }
    }
} else {
    Write-Step "Ollama (skipped)"
}

# ── Extension VSIX ───────────────────────────────────────────────────────────
if (-not $SkipExtension) {
    Write-Step "VS Code / Cursor extension"
    $node = Get-Command node -ErrorAction SilentlyContinue
    $npm = Get-Command npm -ErrorAction SilentlyContinue
    $extDir = Join-Path $Root "extension"
    if (-not $node -or -not $npm) {
        Write-Warn "Node.js/npm not found. Install from https://nodejs.org to build the extension."
        Write-Warn "Or install a prebuilt .vsix later with: cursor --install-extension <file.vsix>"
    } else {
        Push-Location $extDir
        try {
            npm install
            if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
            npm run package
            if ($LASTEXITCODE -ne 0) { throw "npm run package failed" }
            $vsix = Get-ChildItem -Path $extDir -Filter "*.vsix" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if (-not $vsix) { throw "No .vsix produced" }
            Write-Ok "Built $($vsix.Name)"

            $installed = $false
            foreach ($cli in @("cursor", "code")) {
                $cmd = Get-Command $cli -ErrorAction SilentlyContinue
                if (-not $cmd) { continue }
                & $cli --install-extension $vsix.FullName
                if ($LASTEXITCODE -eq 0) {
                    Write-Ok "Installed into $cli"
                    $installed = $true
                    break
                }
            }
            if (-not $installed) {
                Write-Warn "Could not auto-install. In Cursor/VS Code: Extensions → … → Install from VSIX →"
                Write-Warn "  $($vsix.FullName)"
            }
        } catch {
            Write-Fail "$_"
            $failed = $true
        } finally {
            Pop-Location
        }
    }
} else {
    Write-Step "Extension (skipped)"
}

# ── Optional start ───────────────────────────────────────────────────────────
if ($Start -and -not $failed -and (Test-Path $venvPython)) {
    Write-Step "Starting Claude proxy"
    & (Join-Path $PSScriptRoot "start_stack.ps1")
}

# ── Summary ──────────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "----------------------------------------"
if ($failed) {
    Write-Fail "Setup completed with errors. Fix the XX lines above and re-run Setup.bat"
    exit 1
}

Write-Ok "Setup complete"
Write-Host ""
Write-Host "Next steps:" -ForegroundColor White
Write-Host "  1. Keep Ollama running (Ollama app or: ollama serve)"
Write-Host "  2. Start proxy:  .\scripts\start_stack.ps1   (or Claude Bridge: Start Proxy)"
Write-Host "  3. Log in to Claude.ai in the Playwright window"
Write-Host "  4. Open Cursor/VS Code → Claude Bridge sidebar → Chat"
Write-Host "  5. When using other projects, set claudeBridge.proxyRepoPath to:"
Write-Host "       $Root"
Write-Host ""
Write-Host "Health check:  curl.exe http://127.0.0.1:8010/health"
Write-Host "Default model: $Model"
exit 0
