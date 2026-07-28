# Windows notes (Playwright / Claude proxy)

## First-time install

Double-click **`Setup.bat`** at the repo root (creates `venv311`, installs deps + Chromium, pulls `qwen2.5-coder:7b`, builds/installs the extension VSIX when Node is available).

Then: `.\scripts\start_stack.ps1` → log in in Playwright → open Claude Bridge chat.

## Prefer IPv4

Use `http://127.0.0.1:8010`, not `localhost`. On Windows, `localhost` often resolves to `::1`, and Docker Desktop frequently owns IPv6 `:8000` / related ports.

## Playwright crashes

This project already:
- Recovers crashed pages
- Avoids uvicorn `--reload` (it kills the browser)
- Uses a visible Chromium window (`HEADLESS=False`) — Cloudflare often blocks headless

If the browser still dies often:

1. Close extra Chromium windows from old proxy runs
2. Restart the proxy after login once cookies are in `profiles/<id>/claude_session.json`
3. Optional: run the proxy under **WSL2** (Ubuntu) with a display / X server, or keep using Windows but avoid sleep/lock while Playwright is mid-request

## Selenium fallback (not implemented)

A Selenium driver is a possible later fallback. Prefer fixing Playwright recovery first; Selenium would duplicate the same brittle Claude.ai selectors.

## Multi-account profiles

```text
profiles/
  default/claude_session.json
  work/claude_session.json
```

```bash
curl -X POST http://127.0.0.1:8010/profiles/work/init
# log in in the Playwright window, then:
curl http://127.0.0.1:8010/profiles/work
```

Extension setting `claudeBridge.claudeProfiles` should list those ids for 429 rotation.
