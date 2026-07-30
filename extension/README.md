# Claude Bridge Agent (VS Code extension)

Side-panel chat that uses **Ollama** as the intermediate model and your local **Claude Free Proxy** for hard coding work.

## Prerequisites

**Easiest:** from the Proxy bridge repo, double-click `Setup.bat` (or Command Palette → **Claude Bridge: Run One-Click Setup**).

Manual:

1. Claude proxy running: from repo root  
   `..\venv311\Scripts\python.exe ..\app.py`  
   Health: `http://127.0.0.1:8010/health`
2. [Ollama](https://ollama.com) running locally with a model:  
   `ollama pull qwen2.5-coder:3b`
3. This folder compiled: `npm install && npm run compile`

## Run (Extension Development Host)

From the **repo root** (parent of `extension/`):

1. Open the folder in VS Code / Cursor
2. Press **F5** (uses `.vscode/launch.json` → *Run Extension*)
3. In the new window: open the **Claude Bridge** activity bar icon → **Chat**, or Command Palette → **Claude Bridge: Open Chat**

## Commands

| Command | What it does |
|---------|----------------|
| Claude Bridge: Open Chat | Focus sidebar chat |
| Claude Bridge: Start Proxy (terminal) | Runs `app.py` in a new terminal |
| Claude Bridge: Run One-Click Setup | Runs `scripts/setup_windows.ps1` (venv, Chromium, model, VSIX) |
| Claude Bridge: Add Claude Account | `POST /profiles/{id}/init` + save profile id in settings |

## Chat slash commands

- `/model <name>` — switch Ollama model mid-thread
- `/profile <id>` — set active Claude cookie profile
- `/status` — proxy + Ollama health
- `/reset` — clear agent memory and chat history
- `/stop` — halt agent loop after current step

Chat history is restored across sessions. Header shows profile dropdown, proxy/Ollama health, context gauge, **MD** export, and **Term** capture. Quick-action chips are under the input (`claudeBridge.quickActions`). Explorer: right-click a file → **Ask Claude Bridge about this**.

On activate, proxy auto-starts if down (`claudeBridge.autoStartProxy` + set `claudeBridge.proxyRepoPath` when using other folders).

## Settings (`claudeBridge.*`)

| Setting | Default |
|---------|---------|
| `ollamaUrl` | `http://127.0.0.1:11434` |
| `ollamaModel` | `qwen2.5-coder:3b` |
| `fastClaudeRoute` | `true` (skip Ollama for normal Q&A) |
| `claudeProxyUrl` | `http://127.0.0.1:8010` |
| `claudeProfiles` | `["default"]` — rotated on HTTP 429 |
| `activeClaudeProfile` | `default` — used first; also switch in chat header |
| `proxyPythonPath` | `venv311/Scripts/python.exe` — for Start Proxy command |

## Agent protocol

Ollama must return **strict JSON** steps: `answer`, `request_context`, `search_workspace`, `list_dir`, `request_claude`, `apply_patch`. Invalid JSON is reprompted up to 3 times. Patches require your approval before apply.

## Package

```bash
npm run compile
npm run package
```

Produces a `.vsix` you can install with `code --install-extension …`.
