#!/usr/bin/env bash
# One-click setup for Claude Bridge on macOS and Linux.
# Mirrors setup_windows.ps1 — Python venv + deps + Playwright + Ollama model + VSIX.
#
# Usage:
#   ./scripts/setup.sh                      # full setup
#   ./scripts/setup.sh --skip-ollama        # skip model pull
#   ./scripts/setup.sh --skip-extension     # proxy + model only
#   ./scripts/setup.sh --start              # also launch the proxy
#   ./scripts/setup.sh --model gemma3:4b    # different Ollama model

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
MODEL="qwen2.5-coder:3b"
SKIP_OLLAMA=0
SKIP_EXTENSION=0
START=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-ollama)    SKIP_OLLAMA=1 ;;
    --skip-extension) SKIP_EXTENSION=1 ;;
    --start)          START=1 ;;
    --model)          MODEL="$2"; shift ;;
    *) echo "Unknown argument: $1" ;;
  esac
  shift
done

FAILED=0
VENV_PYTHON=""

step()  { printf '\n\033[36m==> %s\033[0m\n' "$*"; }
ok()    { printf '\033[32m  OK  %s\033[0m\n' "$*"; }
warn()  { printf '\033[33m  !!  %s\033[0m\n' "$*"; }
fail()  { printf '\033[31m  XX  %s\033[0m\n' "$*"; FAILED=1; }

echo ""
echo "Claude Bridge setup"
echo "Repo: $ROOT"
echo "Model: $MODEL"

cd "$ROOT"

# ── .env ─────────────────────────────────────────────────────────────────────
step "Config (.env)"
if [[ ! -f ".env" ]]; then
  if [[ -f ".env.example" ]]; then
    cp .env.example .env
    ok "Created .env from .env.example"
  else
    warn ".env.example missing — skipping"
  fi
else
  ok ".env already present"
fi

# ── Python venv ───────────────────────────────────────────────────────────────
step "Python environment (venv311)"

find_python311() {
  for cmd in python3.12 python3.11 python3 python; do
    if command -v "$cmd" &>/dev/null; then
      local ver
      ver=$("$cmd" -c "import sys; print('{}.{}'.format(*sys.version_info[:2]))" 2>/dev/null || echo "0.0")
      local major minor
      major=$(echo "$ver" | cut -d. -f1)
      minor=$(echo "$ver" | cut -d. -f2)
      if [[ "$major" -ge 3 ]] && [[ "$minor" -ge 11 ]]; then
        echo "$cmd"
        return 0
      fi
    fi
  done
  return 1
}

if [[ -f "venv311/bin/python" ]]; then
  ok "venv311 already exists"
  VENV_PYTHON="$ROOT/venv311/bin/python"
else
  PY=$(find_python311 || true)
  if [[ -z "$PY" ]]; then
    fail "Python 3.11+ not found."
    echo "     Install from https://www.python.org/downloads/"
    echo "     macOS: brew install python@3.12"
    echo "     Ubuntu/Debian: sudo apt install python3.12 python3.12-venv"
  else
    echo "  Using: $PY ($("$PY" --version))"
    "$PY" -m venv venv311
    VENV_PYTHON="$ROOT/venv311/bin/python"
    ok "Created venv311"
  fi
fi

if [[ -n "$VENV_PYTHON" ]] && [[ -f "$VENV_PYTHON" ]]; then
  step "Install Python packages"
  "$VENV_PYTHON" -m pip install --upgrade pip --quiet
  "$VENV_PYTHON" -m pip install -r requirements.txt || fail "pip install failed"
  ok "requirements.txt installed"

  step "Install Playwright Chromium"
  "$VENV_PYTHON" -m playwright install chromium || fail "playwright install chromium failed"
  ok "Chromium ready"
fi

# ── Ollama ────────────────────────────────────────────────────────────────────
if [[ $SKIP_OLLAMA -eq 0 ]]; then
  step "Ollama model ($MODEL)"
  if ! command -v ollama &>/dev/null; then
    warn "Ollama not in PATH."
    warn "macOS: brew install ollama  OR  https://ollama.com"
    warn "Linux: curl -fsSL https://ollama.com/install.sh | sh"
    warn "Then: ollama pull $MODEL"
  else
    echo "  Pulling $MODEL (may take several minutes)…"
    ollama pull "$MODEL" || fail "ollama pull failed"
    ok "$MODEL available"
  fi
else
  step "Ollama (skipped)"
fi

# ── Extension VSIX ────────────────────────────────────────────────────────────
if [[ $SKIP_EXTENSION -eq 0 ]]; then
  step "VS Code / Cursor extension"
  if ! command -v node &>/dev/null || ! command -v npm &>/dev/null; then
    warn "Node.js/npm not found."
    warn "macOS: brew install node  OR  https://nodejs.org"
    warn "Ubuntu/Debian: sudo apt install nodejs npm"
  else
    pushd extension > /dev/null
    npm install || { fail "npm install failed"; popd > /dev/null; }
    npm run package || { fail "npm run package failed"; popd > /dev/null; }

    VSIX=$(ls -t ./*.vsix 2>/dev/null | head -1 || true)
    if [[ -z "$VSIX" ]]; then
      fail "No .vsix produced"
    else
      ok "Built $VSIX"
      INSTALLED=0
      for cli in cursor code; do
        if command -v "$cli" &>/dev/null; then
          "$cli" --install-extension "$VSIX" && INSTALLED=1 && ok "Installed into $cli" && break
        fi
      done
      if [[ $INSTALLED -eq 0 ]]; then
        warn "Could not auto-install the extension."
        warn "In Cursor/VS Code: Extensions → ⋯ → Install from VSIX → $(pwd)/$VSIX"
      fi
    fi
    popd > /dev/null
  fi
else
  step "Extension (skipped)"
fi

# ── Optional start ─────────────────────────────────────────────────────────────
if [[ $START -eq 1 ]] && [[ $FAILED -eq 0 ]] && [[ -n "$VENV_PYTHON" ]]; then
  step "Starting Claude proxy"
  "$VENV_PYTHON" "$ROOT/app.py" &
  PROXY_PID=$!
  ok "Proxy started in background (PID: $PROXY_PID)"
fi

# ── Summary ────────────────────────────────────────────────────────────────────
echo ""
echo "----------------------------------------"
if [[ $FAILED -ne 0 ]]; then
  fail "Setup completed with errors. Fix the XX lines above and re-run."
  exit 1
fi

ok "Setup complete"
echo ""
echo "Next steps:"
echo "  1. Keep Ollama running:  ollama serve"
echo "  2. Start proxy:          source venv311/bin/activate && python app.py"
echo "     (or:                  ./scripts/setup.sh --start)"
echo "  3. Log in to Claude.ai in the Playwright window that opens"
echo "  4. Open Cursor/VS Code → Claude Bridge sidebar → Chat"
echo "  5. When using other projects, set claudeBridge.proxyRepoPath to:"
echo "       $ROOT"
echo ""
echo "Health check:  curl http://127.0.0.1:8010/health"
echo "Selector test: curl http://127.0.0.1:8010/health/selectors"
echo "Default model: $MODEL"
exit 0
