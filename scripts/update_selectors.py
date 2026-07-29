"""
update_selectors.py — Probe the live Claude.ai DOM and regenerate config.py selectors.

Run this whenever the proxy stops working after a Claude.ai UI update:
    python scripts/update_selectors.py           # probe and print suggestions
    python scripts/update_selectors.py --apply   # also overwrite config.py

The script loads any saved session cookies so it can reach the logged-in UI.
If no session exists it still probes the public page (fewer elements visible).
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
from pathlib import Path

# Allow importing from the repo root
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from playwright.async_api import async_playwright

from config import Config

SESSION_FILE = ROOT / "profiles" / Config.DEFAULT_PROFILE_ID / "claude_session.json"
LEGACY_SESSION = ROOT / "claude_session.json"


# ── DOM probing ───────────────────────────────────────────────────────────────

PROBE_JS = """
() => {
  function walk(root, acc) {
    root.querySelectorAll('*').forEach(el => {
      acc.push(el);
      if (el.shadowRoot) walk(el.shadowRoot, acc);
    });
    return acc;
  }

  const all = walk(document, []);
  return all
    .filter(el => {
      const tag   = (el.tagName || '').toUpperCase();
      const role  = el.getAttribute?.('role') || '';
      const ce    = el.getAttribute?.('contenteditable') || '';
      const tid   = el.getAttribute?.('data-testid') || '';
      const aria  = (el.getAttribute?.('aria-label') || '').toLowerCase();
      const cls   = String(el.className || '');
      const ph    = el.getAttribute?.('placeholder') || el.getAttribute?.('data-placeholder') || '';
      const type_ = (el.getAttribute?.('type') || '').toLowerCase();
      return (
        ce === 'true' ||
        role === 'textbox' ||
        tag === 'TEXTAREA' ||
        (tag === 'INPUT' && type_ !== 'hidden') ||
        tag === 'BUTTON' ||
        role === 'button' ||
        tid ||
        aria.includes('send') || aria.includes('message') ||
        aria.includes('write') || aria.includes('reply') ||
        cls.includes('ProseMirror') || cls.includes('lexical') ||
        ph
      );
    })
    .slice(0, 60)
    .map(el => ({
      tag:       el.tagName,
      role:      el.getAttribute?.('role') || null,
      ce:        el.getAttribute?.('contenteditable') || null,
      testid:    el.getAttribute?.('data-testid') || null,
      aria:      el.getAttribute?.('aria-label') || null,
      ph:        el.getAttribute?.('placeholder') || el.getAttribute?.('data-placeholder') || null,
      cls:       String(el.className || '').slice(0, 120),
      type_:     el.getAttribute?.('type') || null,
      lexical:   el.getAttribute?.('data-lexical-editor') || null,
    }));
}
"""


def _load_session() -> list[dict]:
    for path in (SESSION_FILE, LEGACY_SESSION):
        if path.exists():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                cookies = data.get("cookies", [])
                if cookies:
                    print(f"  Loaded session from {path.relative_to(ROOT)}")
                    return cookies
            except Exception:
                pass
    print("  No saved session found — probing public page (fewer elements visible)")
    return []


def _derive_selectors(elements: list[dict]) -> dict[str, list[str]]:
    """
    Given the probed element list, infer likely selectors for each key UI role.
    Returns a dict with the same keys as Config.SELECTORS.
    """
    chat_input: list[str] = []
    send_button: list[str] = []
    stop_button: list[str] = []
    response:    list[str] = []

    for el in elements:
        tag    = (el.get("tag") or "").upper()
        role   = el.get("role") or ""
        ce     = el.get("ce") or ""
        testid = el.get("testid") or ""
        aria   = (el.get("aria") or "").lower()
        cls    = el.get("cls") or ""
        ph     = el.get("ph") or ""
        lexical = el.get("lexical") or ""

        # ── Chat input candidates ─────────────────────────────────────────────
        if ce == "true":
            if "ProseMirror" in cls:
                sel = f"div.ProseMirror[contenteditable='true']"
                if sel not in chat_input:
                    chat_input.append(sel)
            if lexical == "true":
                sel = "div[data-lexical-editor='true']"
                if sel not in chat_input:
                    chat_input.append(sel)
            if testid and ("composer" in testid or "input" in testid):
                sel = f"[data-testid='{testid}']"
                if sel not in chat_input:
                    chat_input.append(sel)
            if role == "textbox":
                sel = "div[contenteditable='true'][role='textbox']"
                if sel not in chat_input:
                    chat_input.append(sel)
            # Generic fallback
            if "div[contenteditable='true']" not in chat_input:
                chat_input.append("div[contenteditable='true']")
        if tag == "TEXTAREA":
            if "textarea" not in chat_input:
                chat_input.append("textarea")
        if role == "textbox" and tag != "TEXTAREA":
            if ph:
                sel = f"[placeholder='{ph}']" if len(ph) < 60 else None
                if sel and sel not in chat_input:
                    chat_input.append(sel)

        # ── Send button candidates ────────────────────────────────────────────
        if tag == "BUTTON" or role == "button":
            if aria and ("send" in aria):
                sel = f'button[aria-label="{el.get("aria")}"]'
                if sel not in send_button:
                    send_button.append(sel)
            if testid and "send" in testid:
                sel = f"[data-testid='{testid}']"
                if sel not in send_button:
                    send_button.append(sel)

        # ── Stop button candidates ────────────────────────────────────────────
        if tag == "BUTTON" or role == "button":
            if aria and "stop" in aria:
                sel = f'button[aria-label*="Stop" i]'
                if sel not in stop_button:
                    stop_button.append(sel)
            if testid and "stop" in testid:
                sel = f"[data-testid='{testid}']"
                if sel not in stop_button:
                    stop_button.append(sel)

    # Defaults if nothing was found
    if not chat_input:
        chat_input = ["div[contenteditable='true']", "textarea"]
    if not send_button:
        send_button = ['button[aria-label*="Send" i]', 'button[type="submit"]']
    if not stop_button:
        stop_button = ['button[aria-label*="Stop" i]']

    # Response selectors: these we can't auto-detect without a real message thread,
    # so keep the known list as a base.
    response = [
        ".font-claude-response",
        "[data-is-streaming]",
        'div[data-testid="assistant-message"]',
        'div[data-testid*="assistant"]',
        'div[data-testid*="message"]',
        "div.font-claude-message",
        '[class*="font-claude"]',
    ]

    return {
        "chat_input": chat_input,
        "send_button": send_button,
        "stop_button": stop_button,
        "response": response,
        "login_button": [
            "text=Log in",
            "text=Sign in",
            'a[href*="login"]',
            'button:has-text("Log in")',
            'button:has-text("Sign in")',
        ],
    }


def _render_selectors_python(selectors: dict[str, list[str]]) -> str:
    lines = ["    SELECTORS = {"]
    for key, vals in selectors.items():
        lines.append(f'        "{key}": [')
        for v in vals:
            v_escaped = v.replace("\\", "\\\\").replace('"', '\\"')
            lines.append(f'            "{v_escaped}",')
        lines.append("        ],")
    lines.append("    }")
    return "\n".join(lines)


def _patch_config(new_selectors_block: str) -> None:
    config_path = ROOT / "config.py"
    text = config_path.read_text(encoding="utf-8")
    # Replace the SELECTORS = { ... } block
    new_text = re.sub(
        r"    SELECTORS\s*=\s*\{.*?\}",
        new_selectors_block,
        text,
        flags=re.DOTALL,
    )
    if new_text == text:
        print("\nWARNING: Could not locate SELECTORS block in config.py — printing only.")
        return
    config_path.write_text(new_text, encoding="utf-8")
    print(f"\nUpdated {config_path}")


# ── Main ──────────────────────────────────────────────────────────────────────

async def run(apply: bool) -> None:
    cookies = _load_session()

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(
            headless=True,
            args=["--disable-blink-features=AutomationControlled", "--no-sandbox"],
        )
        context = await browser.new_context(
            viewport={"width": 1280, "height": 900},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
        )
        if cookies:
            await context.add_cookies(cookies)

        page = await context.new_page()

        print("\nNavigating to claude.ai/new …")
        try:
            await page.goto("https://claude.ai/new", wait_until="domcontentloaded", timeout=30000)
        except Exception as exc:
            print(f"Navigation error: {exc}")

        print("Waiting for DOM to settle (3 s)…")
        await asyncio.sleep(3)

        url = page.url
        print(f"Current URL: {url}")

        print("\nProbing DOM…")
        elements: list[dict] = await page.evaluate(PROBE_JS)
        print(f"Found {len(elements)} interesting elements")

        # Also dump to debug_dom.json for manual inspection
        dump_path = ROOT / "debug_dom.json"
        dump_path.write_text(
            json.dumps({"url": url, "elements": elements}, indent=2), encoding="utf-8"
        )
        print(f"DOM dump saved to {dump_path.name}")

        # Test current selectors
        print("\n── Current selector probe ──────────────────────────────────")
        for key, sels in Config.SELECTORS.items():
            found = None
            for sel in sels:
                try:
                    if await page.locator(sel).count() > 0:
                        found = sel
                        break
                except Exception:
                    continue
            status = f"✓  {found}" if found else "✗  (none matched)"
            print(f"  {key:15s}  {status}")

        await browser.close()

    # Derive new selectors from what we saw
    suggested = _derive_selectors(elements)
    block = _render_selectors_python(suggested)

    print("\n── Suggested SELECTORS block ───────────────────────────────")
    print(block)

    if apply:
        _patch_config(block)
        print("\nconfig.py updated. Restart the proxy for changes to take effect.")
    else:
        print("\nRun with --apply to write these into config.py automatically.")
        print("Or manually copy the block above into the SELECTORS dict in config.py.")


def main() -> None:
    apply = "--apply" in sys.argv
    asyncio.run(run(apply))


if __name__ == "__main__":
    main()
