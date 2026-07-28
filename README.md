# Claude Free Proxy + VS Code Bridge

Local FastAPI proxy that drives free Claude.ai via Playwright, plus a VS Code extension that uses **Ollama** as the intermediate agent and Claude for hard coding (with multi-account cookie profiles).

## Features

- OpenAI-compatible `POST /v1/chat/completions` (JSON + SSE)
- Multi-profile cookies under `profiles/<id>/`
- Rate-limit detection → HTTP **429** `claude_rate_limited`
- Per-profile request locks
- VS Code side-panel agent (Ollama + Claude rotation + approve-to-apply patches)

## Quick start (proxy)

```powershell
.\venv311\Scripts\Activate.ps1
pip install -r requirements.txt
playwright install chromium
python app.py
```

Log in in the Playwright window, then:

```powershell
curl http://127.0.0.1:8010/health
python test_proxy.py
python scripts\smoke_check.py
python -m pytest tests/ -v
```

## VS Code extension

See [extension/README.md](extension/README.md).

From repo root press **F5** (*Run Extension*), or:

```powershell
cd extension
npm install
npm run compile
```

## Configuration (`.env`)

| Variable | Default | Meaning |
|----------|---------|---------|
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `8010` | Listen port (avoid Docker on 8000) |
| `HEADLESS` | `False` | Keep false — Cloudflare often blocks headless |
| `TIMEOUT` | `120` | Seconds waiting for Claude reply |
| `LOGIN_TIMEOUT` | `300` | Manual login wait |
| `STABLE_SECONDS` | `0.8` | Seconds of stable text before response is returned |
| `POLL_MS` | `200` | Response polling interval in milliseconds |
| `MOCK_FALLBACK` | `False` | Fake completions when Claude down |
| `PROFILES_DIR` | `profiles` | Cookie profile root |
| `DEFAULT_PROFILE_ID` | `default` | Default profile |
| `DEBUG_RATE_LIMIT` | `False` | Log matched rate-limit phrases |
| `RATE_LIMIT_PHRASES` | (built-in list) | Comma-separated phrases |
| `PROXY_API_KEY` | empty | Optional `Bearer` auth |

## Multi-profile API

- `GET /profiles`
- `GET /profiles/{id}`
- `POST /profiles/{id}/init`
- Chat: body `claude_profile_id` or header `X-Claude-Profile`

Legacy root `claude_session.json` is auto-copied to `profiles/default/` on first use.

## Architecture

```text
VS Code chat → Ollama (JSON agent steps)
                  ↓ request_claude
            Claude proxy :8010 → Playwright → claude.ai
                  ↓ 429
            next cookie profile
                  ↓ apply_patch (user approves)
            workspace file edits
```

## Windows tips

See [docs/WINDOWS.md](docs/WINDOWS.md).

## Notes

Personal / educational use only. Claude.ai UI and rate limits change; selectors may need updates in `config.py`.
