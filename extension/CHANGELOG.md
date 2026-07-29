# Changelog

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
