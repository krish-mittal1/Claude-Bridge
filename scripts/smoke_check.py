"""
Non-destructive smoke checks for the local stack.

Usage:
  .\\venv311\\Scripts\\python.exe scripts\\smoke_check.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def ok(msg: str) -> None:
    print(f"  OK  {msg}")


def fail(msg: str) -> None:
    print(f" FAIL {msg}")


def main() -> int:
    errors = 0
    print("=== Claude Bridge smoke check ===\n")

    print("[1] Imports")
    try:
        from config import Config
        from profile_manager import list_profile_ids, migrate_legacy_session_if_needed, sanitize_profile_id
        from rate_limit import is_rate_limited
        from app import format_messages_for_claude, handle_claude_response

        ok("config / profile_manager / rate_limit / app")
    except Exception as exc:
        fail(f"import: {exc}")
        return 1

    print("[2] Profile migration")
    try:
        migrated = migrate_legacy_session_if_needed()
        profiles = list_profile_ids()
        default_session = ROOT / "profiles" / Config.DEFAULT_PROFILE_ID / "claude_session.json"
        ok(f"profiles={profiles}, migrated={migrated}, session_exists={default_session.exists()}")
    except Exception as exc:
        fail(str(exc))
        errors += 1

    print("[3] Rate-limit heuristics")
    try:
        assert is_rate_limited("You've hit the rate limit")
        assert not is_rate_limited("Here is some Python code")
        ok("phrase detection")
    except Exception as exc:
        fail(str(exc))
        errors += 1

    print("[4] Message formatting")
    try:
        text = format_messages_for_claude(
            [{"role": "user", "content": "hi"}, {"role": "system", "content": "be brief"}]
        )
        assert "[User]" in text and "[System]" in text
        resp = handle_claude_response("Error: Rate limited: message limit", "x", "m")
        assert getattr(resp, "status_code", None) == 429
        ok("format + 429 mapping")
    except Exception as exc:
        fail(str(exc))
        errors += 1

    print("[5] Profile id validation")
    try:
        sanitize_profile_id("default")
        try:
            sanitize_profile_id("../evil")
            fail("expected ValueError for bad id")
            errors += 1
        except ValueError:
            ok("sanitize_profile_id")
    except Exception as exc:
        fail(str(exc))
        errors += 1

    print("[6] Proxy HTTP (optional)")
    try:
        import httpx

        base = f"http://{Config.HOST}:{Config.PORT}"
        with httpx.Client(timeout=2.0) as client:
            health = client.get(f"{base}/health")
            models = client.get(f"{base}/v1/models")
            profiles_http = client.get(f"{base}/profiles")
        ok(f"health={health.status_code} models={models.status_code} profiles={profiles_http.status_code}")
        if health.status_code == 200:
            print(f"       {health.text}")
        if profiles_http.status_code == 200:
            print(f"       {profiles_http.text}")
    except Exception as exc:
        print(f"  SKIP proxy not reachable ({exc})")

    print("[7] Ollama HTTP (optional)")
    try:
        import httpx

        with httpx.Client(timeout=2.0) as client:
            r = client.get("http://127.0.0.1:11434/api/tags")
        if r.status_code == 200:
            data = r.json()
            names = [m.get("name") for m in data.get("models", [])][:8]
            ok(f"ollama up, models={names}")
        else:
            print(f"  SKIP ollama status {r.status_code}")
    except Exception as exc:
        print(f"  SKIP ollama not reachable ({exc})")

    print("[8] Extension build artifacts")
    ext_js = ROOT / "extension" / "out" / "extension.js"
    pkg = ROOT / "extension" / "package.json"
    if pkg.exists() and ext_js.exists():
        ok(f"extension compiled ({ext_js.stat().st_size} bytes)")
    elif pkg.exists():
        print("  SKIP extension/out missing — run: cd extension && npm run compile")
    else:
        fail("extension/package.json missing")
        errors += 1

    print()
    if errors:
        print(f"Smoke check finished with {errors} failure(s).")
        return 1
    print("Smoke check passed (offline checks OK; HTTP skips are fine if services are down).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
