# Start Claude proxy in a new terminal (Ollama must be running separately).
$Root = Split-Path -Parent $PSScriptRoot
$Python = Join-Path $Root "venv311\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    Write-Host "venv311 not found. Use: python -m venv venv311 && pip install -r requirements.txt"
    exit 1
}
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "cd '$Root'; & '$Python' app.py"
)
Write-Host "Started Claude proxy in a new window. Log in via Playwright when prompted."
Write-Host "Health: http://127.0.0.1:8010/health"
Write-Host "Start Ollama separately: ollama serve"
