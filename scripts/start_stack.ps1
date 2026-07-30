# Start Claude proxy in a new terminal (Ollama must be running separately).
$Root = Split-Path -Parent $PSScriptRoot
$Python = Join-Path $Root "venv311\Scripts\python.exe"
$Model = "qwen2.5-coder:3b"

if (-not (Test-Path $Python)) {
    Write-Host "venv311 not found. Double-click Setup.bat (or: .\scripts\setup_windows.ps1)"
    exit 1
}

Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "cd '$Root'; & '$Python' app.py"
)
Write-Host "Started Claude proxy in a new window. Log in via Playwright when prompted."
Write-Host "Health: http://127.0.0.1:8010/health"

$ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollama) {
    Write-Host "Ollama not found - install from https://ollama.com then: ollama pull $Model"
} else {
    Write-Host "Ensure Ollama is running and has model: ollama pull $Model"
}
