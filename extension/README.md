# Claude Bridge Agent (VS Code extension)

Side-panel chat that uses **Ollama** as the intermediate model and your local **Claude Free Proxy** for hard coding work.

## Prerequisites

1. Claude proxy running: from repo root  
   `..\venv311\Scripts\python.exe ..\app.py`  
   Health: `http://127.0.0.1:8010/health`
2. [Ollama](https://ollama.com) running locally with a model:  
   `ollama pull llama3.2`
3. This folder compiled: `npm install && npm run compile`

## Run (Extension Development Host)

From the **repo root** (parent of `extension/`):

1. Open the folder in VS Code / Cursor
2. Press **F5** (uses `.vscode/launch.json` → *Run Extension*)
3. In the new window: Command Palette → **Claude Bridge: Open Chat**

Or open only `extension/` and launch with `"--extensionDevelopmentPath=${workspaceFolder}"`.

## Commands

| Command | What it does |
|---------|----------------|
| Claude Bridge: Open Chat | Side panel agent chat |
| Claude Bridge: Add Claude Account | `POST /profiles/{id}/init` + save profile id in settings |

## Chat slash commands

- `/model <name>` — switch Ollama model mid-thread
- `/status` — Claude proxy health
- `/reset` — clear Ollama conversation
- `/stop` — halt agent loop after current step

## Settings (`claudeBridge.*`)

| Setting | Default |
|---------|---------|
| `ollamaUrl` | `http://127.0.0.1:11434` |
| `ollamaModel` | `llama3.2` |
| `claudeProxyUrl` | `http://127.0.0.1:8010` |
| `claudeProfiles` | `["default"]` — rotated on HTTP 429 |

## Agent protocol

Ollama must return **strict JSON** steps: `answer`, `request_context`, `search_workspace`, `list_dir`, `request_claude`, `apply_patch`. Invalid JSON is reprompted up to 3 times. Patches require your approval before apply.

## Package

```bash
npm run compile
npm run package
```

Produces a `.vsix` you can install with `code --install-extension …`.
