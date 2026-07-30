# Changelog

## [0.1.13] - 2026-07
### Changed
- Local Ollama is a real planning agent: multi-step explore (list/search/read) with coding-agent knowledge, then Claude
- Hard asks get project tree + candidate files + “files Claude asked for” before deciding
- Richer system/planning prompts; longer think budget on deep turns

## [0.1.12] - 2026-07
### Changed
- File/send/audit asks: Ollama thinks first (up to ~2 min) and chooses paths; also reuses files Claude previously asked for + keyword boost (e.g. websocket)
- `fastClaudeRoute` default is now `false` so the local model decides more often

### Fixed
- Empty Claude replies no longer leave the UI stuck on "Calling Claude…"

## [0.1.11] - 2026-07
### Fixed
- Chat markdown: code fences render as real blocks while streaming; underscore italics no longer wreck Python (`user_id`)
- Code blocks wrap in the narrow sidebar instead of ugly clipped scroll

## [0.1.10] - 2026-07
### Fixed
- Show extension version pill in chat header so you can confirm the loaded build
- Windows path casing no longer blocks reading workspace files
- Exploration status lists which source files are being sent

## [0.1.9] - 2026-07
### Fixed
- "send all relevent files / week points" (typos) now matches exploration mode
- Exploration asks gather real source files from disk (not README-only) and tell Claude not to suggest Claude Code

## [0.1.8] - 2026-07
### Fixed
- Vague asks like "send all relevant files / find weak points" no longer skip straight to Claude with only README — Ollama routes first with a project tree so real source paths get attached

## [0.1.7] - 2026-07
### Fixed
- Fast Claude route no longer attaches only `README.md` when you ask for a real file (e.g. `send main.py to claude`) — it resolves mentioned paths and sends those instead

## [0.1.6] - 2026-07
### Changed
- Ollama is a tiny JSON router only; default model is `qwen2.5-coder:3b` (much faster on CPU)
- `claudeBridge.fastClaudeRoute` (default on): normal Q&A skips Ollama and goes straight to Claude
- Leaner router prompt, 6k context budget, low `num_predict` / temperature on Ollama calls

## [0.1.5] - 2026-07
### Added
- `/commit` — Claude writes a conventional commit message from staged changes, with Commit now / Copy / Dismiss
- `/fix-errors` — send workspace diagnostics to the agent
- `/help`, `/export` slash commands
- CodeLens "⬡ Ask Claude" on functions (toggle via `claudeBridge.enableCodeLens`, capped at 50 per file)
- Undo last applied patch (snapshot before apply)
- Sensitive-file confirmation before sending `.env` / keys / certs to Claude
- History summarization when context approaches the budget
- Attachment size caps (512 KB images, 200 KB text) with inline rejection chips

### Fixed
- `safeGitDiffArgs` refuses shell-metacharacter payloads (so `rm`/`curl` cannot slip through as fake revs)
- CodeLens `EventEmitter` and config listener are disposed on deactivate
- Webview busy state cleared via `done` even for slash commands that only emit status
- `applyCodeBlock` confirms before replacing an entire file

## [0.1.4] - 2026-07
### Added
- Cross-platform proxy launch: auto-detects `venv311` Python on macOS/Linux (`bin/python`) and Windows (`Scripts/python.exe`) — no manual `proxyPythonPath` config needed
- One-click setup routes to `setup.sh` on macOS/Linux and `setup_windows.ps1` on Windows
- `git_diff` agent step: Ollama can now run `git diff` to see workspace changes before answering

### Changed
- `proxyPythonPath` default is now empty (auto-detect); existing explicit paths still respected

## [0.1.3] - 2026-07
### Added
- `direct_answer` step type: Claude's response streams straight to the user, skipping the Ollama summarize round-trip (faster for Q&A and code reviews)
- File/image attachment: drag-and-drop or paperclip button inserts text files as code blocks and images as data URIs
- `/health/selectors` proxy endpoint + `sel ✓/✗` pill in the chat header — shows when Claude.ai UI changes have broken automation
- `scripts/update_selectors.py`: headless DOM probe that regenerates `config.py` selectors after a Claude.ai UI change
- `scripts/setup.sh`: macOS/Linux one-click setup (mirrors `setup_windows.ps1`)
- VS Marketplace metadata: `publisher`, `repository`, `license`, `keywords`

### Fixed
- Streaming bubble no longer duplicates when `direct_answer` finalises

## [0.1.2] - 2026-06
### Added
- Windows one-click setup (`Setup.bat` / `setup_windows.ps1`)
- Default Ollama model changed to `qwen2.5-coder:7b`
- Auto-reset chat when workspace folder changes
- Claude session expiry toast + one auto-retry
- Prevent double-browser race; health checks are launch-free

## [0.1.0] - 2026-05
### Added
- Initial release: Ollama agent loop + Claude browser proxy + VS Code sidebar chat
- Multi-account cookie profile rotation for rate-limit avoidance
- `apply_patch` with diff preview and user approval
- `/reset`, `/model`, `/profile`, `/status`, `/stop` slash commands
