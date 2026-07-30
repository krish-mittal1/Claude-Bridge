import asyncio
import json
import re
import sys
import time
from pathlib import Path
from typing import AsyncIterator, Callable, List, Optional

from playwright.async_api import Locator, Page, async_playwright

from config import Config
from rate_limit import is_rate_limited

_MODIFIER = "Meta" if sys.platform == "darwin" else "Control"


def _profiles_dir() -> Path:
    return Path(__file__).resolve().parent / Config.PROFILES_DIR


class ClaudeWeb:
    """Browser automation wrapper around the free Claude.ai web UI."""

    def __init__(
        self,
        headless: bool = False,
        timeout: int = 120,
        profile_id: str = "default",
    ) -> None:
        self.headless = headless
        self.timeout = timeout
        self.profile_id = profile_id
        self.login_timeout = Config.LOGIN_TIMEOUT
        self.browser = None
        self.context = None
        self.page: Optional[Page] = None
        self.playwright = None
        self.is_ready = False
        self.session_file = self.session_file_for(profile_id)
        self._lock = asyncio.Lock()
        # Sticky chat URL so multi-turn request_claude stays in one Claude thread
        self._thread_url: Optional[str] = None

    @staticmethod
    def session_file_for(profile_id: str) -> Path:
        safe = profile_id.strip() or Config.DEFAULT_PROFILE_ID
        return _profiles_dir() / safe / "claude_session.json"

    async def init(self, wait_for_login: bool = True) -> None:
        print("Starting browser...")
        self.playwright = await async_playwright().start()
        self.browser = await self.playwright.chromium.launch(
            headless=self.headless,
            args=[
                "--disable-blink-features=AutomationControlled",
                "--disable-dev-shm-usage",
                "--no-sandbox",
            ],
        )
        self.context = await self.browser.new_context(
            viewport={"width": 1280, "height": 900},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
            permissions=["clipboard-read", "clipboard-write"],
        )
        self.page = await self.context.new_page()
        self.page.on("crash", lambda: print("WARNING: browser page crashed — will try to recover"))

        if self.session_file.exists():
            await self.load_session()

        print("Opening Claude.ai...")
        await self.page.goto(
            "https://claude.ai/new",
            wait_until="domcontentloaded",
            timeout=60000,
        )
        await self._dismiss_overlays()
        if await self._chat_input_ready() or self._is_chat_url():
            # URL may already be a chat after cookie restore; still verify input.
            if await self._mark_ready_if_possible():
                print("Claude is ready")
                return
        if wait_for_login:
            await self.wait_until_ready()

    async def _page_alive(self) -> bool:
        if not self.page:
            return False
        try:
            await self.page.evaluate("() => true")
            return True
        except Exception:
            return False

    async def _recover_page(self) -> bool:
        """Recreate the page after a Chromium target crash."""
        print("Recovering crashed browser page...")
        try:
            if self.page:
                try:
                    await self.page.close()
                except Exception:
                    pass
            if not self.context:
                return False
            self.page = await self.context.new_page()
            self.page.on("crash", lambda: print("WARNING: browser page crashed — will try to recover"))
            if self.session_file.exists():
                await self.load_session()
            await self.page.goto(
                "https://claude.ai/new",
                wait_until="domcontentloaded",
                timeout=60000,
            )
            print(f"Recovered — now at {self.page.url}")
            return True
        except Exception as exc:
            print(f"Could not recover page: {exc}")
            return False

    def _is_chat_url(self) -> bool:
        if not self.page:
            return False
        url = self.page.url or ""
        if "login" in url or "signin" in url:
            return False
        return "/chat/" in url or url.rstrip("/").endswith("/new") or "/new" in url

    async def _mark_ready_if_possible(self) -> bool:
        await self._dismiss_overlays()
        if await self._chat_input_ready():
            self.is_ready = True
            await self.save_session()
            return True
        # Logged-in chat URL with composer in DOM (may be covered by cookie banner)
        if self._is_chat_url() and await self._composer_in_dom():
            self.is_ready = True
            await self.save_session()
            return True
        return False

    async def _composer_in_dom(self) -> bool:
        assert self.page is not None
        try:
            # Search main document + open shadow roots
            if await self.page.evaluate(
                """() => {
                    function walk(root, acc) {
                      root.querySelectorAll('*').forEach(el => {
                        acc.push(el);
                        if (el.shadowRoot) walk(el.shadowRoot, acc);
                      });
                      return acc;
                    }
                    const els = walk(document, []);
                    return els.some(el => {
                      const ce = el.getAttribute && el.getAttribute('contenteditable');
                      const role = el.getAttribute && el.getAttribute('role');
                      const cls = (el.className && String(el.className)) || '';
                      const tag = el.tagName || '';
                      return ce === 'true'
                        || role === 'textbox'
                        || tag === 'TEXTAREA'
                        || cls.includes('ProseMirror')
                        || cls.includes('lexical')
                        || (el.getAttribute && el.getAttribute('data-lexical-editor') === 'true')
                        || (el.getAttribute && el.getAttribute('data-testid') || '').includes('composer')
                        || (el.getAttribute && el.getAttribute('data-testid') || '').includes('chat-input');
                    });
                }"""
            ):
                return True
            # Playwright locators pierce open shadow DOM better than querySelector
            for selector in (
                "div[data-lexical-editor='true']",
                "[data-testid*='composer']",
                "[data-testid*='chat-input']",
                "[contenteditable='true']",
                "[role='textbox']",
                "div.ProseMirror",
                "textarea",
            ):
                try:
                    if await self.page.locator(selector).count() > 0:
                        return True
                except Exception:
                    continue
            # Also check child frames
            for frame in self.page.frames:
                if frame == self.page.main_frame:
                    continue
                try:
                    if await frame.locator(
                        "[contenteditable='true'], [role='textbox'], textarea, div.ProseMirror, div[data-lexical-editor='true']"
                    ).count():
                        return True
                except Exception:
                    continue
            return False
        except Exception:
            return False

    async def _dump_dom_debug(self) -> None:
        """Write a small DOM snapshot to help fix selectors when Claude UI changes."""
        assert self.page is not None
        try:
            info = await self.page.evaluate(
                """() => {
                    function walk(root, acc) {
                      root.querySelectorAll('*').forEach(el => {
                        acc.push(el);
                        if (el.shadowRoot) walk(el.shadowRoot, acc);
                      });
                      return acc;
                    }
                    const interesting = walk(document, []).filter(el => {
                      const tag = el.tagName || '';
                      const role = el.getAttribute && el.getAttribute('role');
                      const ce = el.getAttribute && el.getAttribute('contenteditable');
                      const testid = (el.getAttribute && el.getAttribute('data-testid')) || '';
                      const aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
                      const placeholder = el.getAttribute && (el.getAttribute('placeholder') || el.getAttribute('data-placeholder'));
                      const cls = (el.className && String(el.className)) || '';
                      return ce || role === 'textbox' || tag === 'TEXTAREA' || tag === 'INPUT'
                        || testid || aria.toLowerCase().includes('send')
                        || aria.toLowerCase().includes('message')
                        || aria.toLowerCase().includes('write')
                        || cls.includes('ProseMirror')
                        || placeholder;
                    }).slice(0, 40).map(el => ({
                      tag: el.tagName,
                      role: el.getAttribute('role'),
                      ce: el.getAttribute('contenteditable'),
                      testid: el.getAttribute('data-testid'),
                      aria: el.getAttribute('aria-label'),
                      placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder'),
                      cls: String(el.className || '').slice(0, 120),
                    }));
                    return {
                      url: location.href,
                      title: document.title,
                      bodySnippet: (document.body && document.body.innerText || '').slice(0, 500),
                      interesting,
                    };
                }"""
            )
            debug_path = Path(__file__).with_name("debug_dom.json")
            with debug_path.open("w", encoding="utf-8") as handle:
                json.dump(info, handle, indent=2)
            print(f"  (wrote DOM debug -> {debug_path.name}, interesting={len(info.get('interesting') or [])})")
        except Exception as exc:
            print(f"  (dom debug failed: {exc})")

    async def wait_until_ready(self) -> None:
        """Poll until Claude UI is usable. Safe to run as a background task."""
        assert self.page is not None
        print("\nPlease log in to Claude.ai in the Chromium window opened by this proxy")
        print("(Not your normal Edge/Chrome — use the Playwright browser.)")
        print("If you see Cookie settings, click Accept.")
        print(f"Waiting up to {self.login_timeout}s for login...\n")

        for remaining in range(self.login_timeout, 0, -1):
            try:
                if not await self._page_alive():
                    print("Page is dead (crash). Attempting recovery...")
                    if not await self._recover_page():
                        await asyncio.sleep(2)
                        continue
                if await self._mark_ready_if_possible():
                    print("Login successful — Claude is ready")
                    return
            except Exception as exc:
                msg = str(exc)
                print(f"Ready-check error: {exc}")
                if "crash" in msg.lower() or "Target closed" in msg or "has been closed" in msg:
                    await self._recover_page()
            if remaining % 15 == 0:
                print(f"Still waiting for chat input... {remaining}s left")
                try:
                    if await self._page_alive():
                        print(f"  (browser URL: {self.page.url})")
                        print(f"  (composer in DOM: {await self._composer_in_dom()})")
                        print(f"  (frames: {len(self.page.frames)})")
                        await self._dump_dom_debug()
                    else:
                        print("  (browser page not alive)")
                except Exception as dump_exc:
                    print(f"  (status dump failed: {dump_exc})")
            await asyncio.sleep(1)

        print("Login was not confirmed; proxy stays unavailable until restart or /reset")
        self.is_ready = False

    async def load_session(self) -> None:
        try:
            with self.session_file.open("r", encoding="utf-8") as handle:
                data = json.load(handle)
            if data.get("cookies"):
                await self.context.add_cookies(data["cookies"])
            print("Session loaded")
        except Exception:
            print("Could not restore prior session")

    async def save_session(self) -> None:
        try:
            if not self.context:
                return
            cookies = await self.context.cookies()
            self.session_file.parent.mkdir(parents=True, exist_ok=True)
            with self.session_file.open("w", encoding="utf-8") as handle:
                json.dump({"cookies": cookies}, handle, indent=2)
            print("Session saved")
        except Exception:
            print("Could not save session")

    async def _first_visible(
        self,
        selectors: List[str],
        *,
        timeout_ms: int = 0,
    ) -> Optional[Locator]:
        assert self.page is not None
        deadline = time.monotonic() + (timeout_ms / 1000.0)
        while True:
            for selector in selectors:
                try:
                    locator = self.page.locator(selector).last
                    if await locator.count() == 0:
                        continue
                    if await locator.is_visible():
                        return locator
                except Exception:
                    continue
            if timeout_ms <= 0 or time.monotonic() >= deadline:
                return None
            await asyncio.sleep(Config.POLL_MS / 1000.0)

    async def _find_chat_input(self, *, timeout_ms: int = 15000) -> Optional[Locator]:
        assert self.page is not None
        deadline = time.monotonic() + (timeout_ms / 1000.0)
        while True:
            # Prefer visible, but accept attached composers (cookie banner can cover them)
            for selector in Config.SELECTORS["chat_input"]:
                try:
                    locator = self.page.locator(selector).last
                    if await locator.count() == 0:
                        continue
                    try:
                        if await locator.is_visible():
                            return locator
                    except Exception:
                        pass
                    # Attached but covered/obscured
                    return locator
                except Exception:
                    continue
            for getter in (
                lambda: self.page.get_by_role("textbox"),
                lambda: self.page.locator("div.ProseMirror"),
                lambda: self.page.locator("[contenteditable='true']"),
                lambda: self.page.get_by_placeholder("How can I help you today?"),
                lambda: self.page.get_by_placeholder("Type / for skills"),
                lambda: self.page.get_by_placeholder(re.compile(r"Type /|help you|Reply", re.I)),
                lambda: self.page.get_by_placeholder("Reply"),
            ):
                try:
                    loc = getter().last
                    if await loc.count():
                        return loc
                except Exception:
                    continue
            if time.monotonic() >= deadline:
                return None
            await asyncio.sleep(Config.POLL_MS / 1000.0)

    async def _chat_input_ready(self) -> bool:
        return (await self._find_chat_input(timeout_ms=800)) is not None

    async def _dismiss_overlays(self) -> None:
        """Best-effort dismiss cookie / consent banners that can block the composer."""
        assert self.page is not None
        candidates = [
            'button:has-text("Accept all")',
            'button:has-text("Accept All")',
            'button:has-text("Accept")',
            'button:has-text("Allow all")',
            'button:has-text("I agree")',
            'button:has-text("Got it")',
            'button:has-text("Agree")',
            '[data-testid="cookie-accept"]',
            'button:has-text("Close")',
            '[aria-label="Close"]',
        ]
        for selector in candidates:
            try:
                btn = self.page.locator(selector).first
                if await btn.count() and await btn.is_visible():
                    await btn.click(timeout=1500)
                    await asyncio.sleep(0.4)
            except Exception:
                continue
        # Cookie banner sometimes uses a link-style control
        try:
            await self.page.evaluate(
                """() => {
                    const texts = ['Accept', 'Accept all', 'Allow all', 'Agree'];
                    const nodes = [...document.querySelectorAll('button, a, [role="button"]')];
                    for (const el of nodes) {
                        const t = (el.innerText || el.textContent || '').trim();
                        if (texts.some(x => t === x || t.startsWith(x))) {
                            el.click();
                            return true;
                        }
                    }
                    return false;
                }"""
            )
        except Exception:
            pass

    async def check_login_status(self) -> None:
        await self.wait_until_ready()

    async def _recover_and_relogin(self) -> None:
        """Navigate back to claude.ai and wait for login after session expiry."""
        self.is_ready = False
        print(f"[{self.profile_id}] Session expired — navigating back to claude.ai to re-login")
        self._thread_url = None
        try:
            if self.page and await self._page_alive():
                await self.page.goto(
                    "https://claude.ai/new",
                    wait_until="domcontentloaded",
                    timeout=30000,
                )
            await self.wait_until_ready()
        except Exception as exc:
            print(f"[{self.profile_id}] Recovery failed: {exc}")

    async def _paste_message(self, chat_input: Locator, message: str) -> None:
        assert self.page is not None
        await chat_input.click(force=True)
        # Clear existing content, then paste (avoids ProseMirror treating \n as submit)
        await self.page.keyboard.press(f"{_MODIFIER}+A")
        await self.page.keyboard.press("Backspace")
        await asyncio.sleep(0.1)

        try:
            await self.page.evaluate(
                """async (text) => {
                    await navigator.clipboard.writeText(text);
                }""",
                message,
            )
            await self.page.keyboard.press(f"{_MODIFIER}+V")
        except Exception:
            # Clipboard may be blocked — fall back to insert_text (keeps newlines)
            await self.page.keyboard.insert_text(message)
        await asyncio.sleep(0.2)

    async def _response_count(self) -> int:
        assert self.page is not None
        for selector in Config.SELECTORS["response"]:
            try:
                count = await self.page.locator(selector).count()
                if count > 0:
                    return count
            except Exception:
                continue
        return 0

    async def _latest_response_text(self) -> str:
        assert self.page is not None

        # Primary: standard response selectors (main conversation body)
        for selector in Config.SELECTORS["response"]:
            try:
                blocks = self.page.locator(selector)
                count = await blocks.count()
                if count == 0:
                    continue
                text = (await blocks.nth(count - 1).inner_text()).strip()
                if text:
                    return text
            except Exception:
                continue

        # Secondary: Claude "Artifacts" panel — rendered separately from the chat body.
        # Claude.ai uses a sliding drawer with class names that vary but consistently
        # contain "artifact" or hold a pre/code block outside the main thread.
        artifact_selectors = [
            '[data-testid="artifact-content"]',
            '[data-testid*="artifact"]',
            'div[class*="artifact"] pre',
            'div[class*="artifact"] code',
            'div[class*="Artifact"] pre',
            # Generic last-resort: last <pre> block visible on the page
            "pre:last-of-type",
        ]
        for selector in artifact_selectors:
            try:
                loc = self.page.locator(selector).last
                if await loc.count() == 0:
                    continue
                # Strip copy-button text via JS to avoid "Copy codePython..." noise
                text = await self.page.evaluate(
                    """(el) => {
                        // Clone so we don't mutate the live DOM
                        const clone = el.cloneNode(true);
                        clone.querySelectorAll('button').forEach(b => b.remove());
                        return clone.innerText || clone.textContent || '';
                    }""",
                    await loc.element_handle(),
                )
                text = (text or "").strip()
                if text:
                    return text
            except Exception:
                continue

        return ""

    async def _is_generating(self) -> bool:
        stop = await self._first_visible(Config.SELECTORS["stop_button"], timeout_ms=0)
        if stop is not None:
            return True
        assert self.page is not None
        # data-is-streaming="true" while tokens are still arriving
        try:
            streaming = self.page.locator('[data-is-streaming="true"]')
            if await streaming.count() > 0:
                return True
        except Exception:
            pass
        return False

    async def _wait_for_response(self, previous_count: int) -> str:
        deadline = time.monotonic() + self.timeout
        last_text = ""
        stable_since: Optional[float] = None
        saw_response = False

        while time.monotonic() < deadline:
            count = await self._response_count()
            if count > previous_count:
                saw_response = True
                text = await self._latest_response_text()
                generating = await self._is_generating()

                if text != last_text:
                    last_text = text
                    stable_since = time.monotonic()
                elif (
                    text
                    and not generating
                    and stable_since is not None
                    and (time.monotonic() - stable_since) >= Config.STABLE_SECONDS
                ):
                    return text

            await asyncio.sleep(Config.POLL_MS / 1000.0)

        if last_text:
            return last_text
        if saw_response:
            return await self._latest_response_text() or "No response received"
        return "No response received"

    async def send_message(
        self,
        message: str,
        on_delta: Optional[Callable[[str], None]] = None,
    ) -> str:
        if not self.is_ready or not self.page:
            return "Error: Claude not ready"

        async with self._lock:
            try:
                print(f"\nSending: {message[:80]}...")
                # Stay on the same Claude thread when we have one (multi-turn memory).
                if (
                    self._thread_url
                    and self.page
                    and await self._page_alive()
                    and "/chat/" in self._thread_url
                ):
                    cur = self.page.url or ""
                    if self._thread_url not in cur:
                        try:
                            await self.page.goto(
                                self._thread_url,
                                wait_until="domcontentloaded",
                                timeout=30000,
                            )
                            await asyncio.sleep(0.8)
                        except Exception as exc:
                            print(f"[{self.profile_id}] Could not restore thread: {exc}")

                chat_input = await self._find_chat_input(timeout_ms=15000)
                if chat_input is None:
                    self.is_ready = False
                    asyncio.create_task(self._recover_and_relogin())
                    return "Error: Session expired — re-initializing Claude. Try again in a moment."

                previous_count = await self._response_count()
                await self._paste_message(chat_input, message)

                send_button = await self._first_visible(
                    Config.SELECTORS["send_button"],
                    timeout_ms=8000,
                )
                if send_button is None:
                    # Fallback: Enter often submits when the composer is focused
                    await self.page.keyboard.press("Enter")
                else:
                    await send_button.click()

                print("Waiting for Claude response...")
                # Stream deltas while waiting if a callback is provided
                if on_delta:
                    text = await self._wait_for_response_streaming(
                        previous_count, on_delta
                    )
                else:
                    text = await self._wait_for_response(previous_count)
                # Remember the chat URL for the next turn
                try:
                    if self.page and "/chat/" in (self.page.url or ""):
                        self._thread_url = self.page.url
                except Exception:
                    pass
                if is_rate_limited(text):
                    return f"Error: Rate limited: {text[:500]}"
                return text
            except Exception as exc:
                print(f"Error while sending message: {exc}")
                return f"Error: {exc}"

    async def _wait_for_response_streaming(
        self,
        previous_count: int,
        on_delta: Callable[[str], None],
    ) -> str:
        deadline = time.monotonic() + self.timeout
        last_text = ""
        stable_since: Optional[float] = None

        while time.monotonic() < deadline:
            count = await self._response_count()
            if count > previous_count:
                text = await self._latest_response_text()
                if text.startswith(last_text) and len(text) > len(last_text):
                    on_delta(text[len(last_text) :])
                elif text != last_text:
                    on_delta(text if not last_text else text[len(last_text) :])
                if text != last_text:
                    last_text = text
                    stable_since = time.monotonic()

                generating = await self._is_generating()
                if (
                    text
                    and not generating
                    and stable_since is not None
                    and (time.monotonic() - stable_since) >= Config.STABLE_SECONDS
                ):
                    return text
            await asyncio.sleep(Config.POLL_MS / 1000.0)

        return last_text or "No response received"

    async def stream_message(self, message: str) -> AsyncIterator[str]:
        """Yield text deltas as Claude generates a reply."""
        queue: asyncio.Queue[Optional[str]] = asyncio.Queue()
        result_holder: List[str] = []

        def on_delta(chunk: str) -> None:
            if chunk:
                queue.put_nowait(chunk)

        async def runner() -> None:
            try:
                text = await self.send_message(message, on_delta=on_delta)
                result_holder.append(text)
            finally:
                queue.put_nowait(None)

        task = asyncio.create_task(runner())
        emitted = ""
        try:
            while True:
                chunk = await queue.get()
                if chunk is None:
                    break
                emitted += chunk
                yield chunk
            # If streaming missed content, emit remaining once
            if result_holder and result_holder[0].startswith(emitted):
                remaining = result_holder[0][len(emitted) :]
                if remaining:
                    yield remaining
            elif result_holder and not emitted and result_holder[0]:
                if not result_holder[0].startswith("Error:"):
                    yield result_holder[0]
        finally:
            await task

    async def reset_conversation(self) -> None:
        try:
            if not self.page:
                return
            self._thread_url = None
            await self.page.goto(
                "https://claude.ai/new",
                wait_until="domcontentloaded",
                timeout=30000,
            )
            await asyncio.sleep(1.5)
            if await self._mark_ready_if_possible():
                print("Conversation reset — new chat ready")
            else:
                self.is_ready = False
                print("Conversation reset, but chat input not ready yet")
                await self.wait_until_ready()
        except Exception as exc:
            print(f"Could not reset conversation: {exc}")
            self.is_ready = False

    async def probe_selectors(self) -> dict:
        """
        Non-destructive check: try every configured selector and report which ones
        match live elements on the current Claude.ai page.

        Claude often hides the send control until the composer has text, so we
        type a temporary space before probing send_button, then clear it.
        """
        if not self.page or not await self._page_alive():
            return {"ok": False, "detail": "browser not running", "chat_input": None, "send_button": None}

        results: dict = {"ok": False, "detail": "", "chat_input": None, "send_button": None, "matched": {}}

        async def first_match(selectors: list[str], name: str) -> str | None:
            for sel in selectors:
                try:
                    loc = self.page.locator(sel).last
                    if await loc.count() > 0:
                        results["matched"][name] = sel
                        return sel
                except Exception:
                    continue
            return None

        chat_sel = await first_match(Config.SELECTORS["chat_input"], "chat_input")

        typed = False
        if chat_sel:
            try:
                box = self.page.locator(chat_sel).last
                await box.click(timeout=2000)
                await self.page.keyboard.type(" ")
                typed = True
            except Exception:
                pass

        send_sel = await first_match(Config.SELECTORS["send_button"], "send_button")

        if typed:
            try:
                await self.page.keyboard.press("Backspace")
            except Exception:
                pass

        results["chat_input"] = chat_sel
        results["send_button"] = send_sel

        if chat_sel and send_sel:
            results["ok"] = True
            results["detail"] = "all critical selectors found"
        elif chat_sel:
            results["ok"] = False
            results["detail"] = "send_button selector broken — check config.py"
        elif send_sel:
            results["ok"] = False
            results["detail"] = "chat_input selector broken — check config.py"
        else:
            results["ok"] = False
            results["detail"] = "no selectors matched — Claude.ai UI may have changed"

        return results

    async def close(self) -> None:
        try:
            if self.browser:
                await self.save_session()
                await self.browser.close()
            if self.playwright:
                await self.playwright.stop()
            print("Closed")
        except Exception as exc:
            print(f"Could not close browser cleanly: {exc}")
