"""Multi-profile Claude browser sessions — one browser per profile."""

from __future__ import annotations

import asyncio
import re
from collections import defaultdict
from pathlib import Path
from typing import AsyncIterator, Dict

from claude_web import ClaudeWeb
from config import Config

_PROFILE_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")


def sanitize_profile_id(profile_id: str) -> str:
    pid = (profile_id or "").strip()
    if not pid or not _PROFILE_ID_RE.match(pid):
        raise ValueError(
            "Invalid profile_id: use 1-64 chars, alphanumeric, underscore, hyphen"
        )
    return pid


def profiles_root() -> Path:
    root = Path(__file__).resolve().parent / Config.PROFILES_DIR
    root.mkdir(parents=True, exist_ok=True)
    return root


def migrate_legacy_session_if_needed() -> bool:
    """Copy root claude_session.json into profiles/default once."""
    legacy = Path(__file__).parent / "claude_session.json"
    target = ClaudeWeb.session_file_for(Config.DEFAULT_PROFILE_ID)
    if legacy.exists() and not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(legacy.read_text(encoding="utf-8"), encoding="utf-8")
        return True
    return False


def list_profile_ids() -> list[str]:
    migrate_legacy_session_if_needed()
    root = profiles_root()
    ids = [p.name for p in root.iterdir() if p.is_dir()]
    if not ids and (Path(__file__).parent / "claude_session.json").exists():
        return [Config.DEFAULT_PROFILE_ID]
    return sorted(set(ids))


class ProfileManager:
    """
    One Playwright browser per profile — no switching, no cookie clears.
    Per-profile locks serialize create/init for the same profile.
    """

    def __init__(self) -> None:
        self._sessions: Dict[str, ClaudeWeb] = {}
        self._profile_locks: Dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    def _lock_for(self, profile_id: str) -> asyncio.Lock:
        return self._profile_locks[profile_id]

    async def _get_or_create_session(self, profile_id: str) -> ClaudeWeb:
        """
        Return the ClaudeWeb for this profile, launching its browser if needed.
        Takes the per-profile lock so concurrent first requests cannot double-launch.
        """
        async with self._lock_for(profile_id):
            if profile_id in self._sessions:
                return self._sessions[profile_id]

            (profiles_root() / profile_id).mkdir(parents=True, exist_ok=True)
            migrate_legacy_session_if_needed()

            web = ClaudeWeb(
                headless=Config.HEADLESS,
                timeout=Config.TIMEOUT,
                profile_id=profile_id,
            )
            try:
                await web.init(wait_for_login=False)
            except Exception:
                # Don't cache a failed session — next call will retry.
                raise
            self._sessions[profile_id] = web
            # Poll for login in the background — callers check is_ready themselves.
            asyncio.create_task(web.wait_until_ready())
            return web

    async def init_profile(self, profile_id: str, *, wait_for_login: bool = False) -> ClaudeWeb:
        profile_id = sanitize_profile_id(profile_id)
        web = await self._get_or_create_session(profile_id)
        if wait_for_login:
            await web.wait_until_ready()
        return web

    async def get_ready(self, profile_id: str) -> bool:
        """
        Readiness check only — never launches Chromium.
        Returns False if this profile has no live session yet.
        """
        profile_id = sanitize_profile_id(profile_id)
        web = self._sessions.get(profile_id)
        return bool(web and web.is_ready)

    async def send_message(self, profile_id: str, prompt: str) -> str:
        profile_id = sanitize_profile_id(profile_id)
        web = await self._get_or_create_session(profile_id)
        return await web.send_message(prompt)

    async def stream_message(self, profile_id: str, prompt: str) -> AsyncIterator[str]:
        profile_id = sanitize_profile_id(profile_id)
        web = await self._get_or_create_session(profile_id)
        async for chunk in web.stream_message(prompt):
            yield chunk

    async def reset(self, profile_id: str) -> None:
        profile_id = sanitize_profile_id(profile_id)
        web = await self._get_or_create_session(profile_id)
        await web.reset_conversation()

    async def probe_selectors(self, profile_id: str) -> dict:
        """Test configured selectors on the live page for the given profile."""
        profile_id = sanitize_profile_id(profile_id)
        web = self._sessions.get(profile_id)
        if not web:
            return {"ok": False, "detail": "profile not initialised", "chat_input": None, "send_button": None}
        return await web.probe_selectors()

    async def close_all(self) -> None:
        for web in self._sessions.values():
            await web.close()
        self._sessions.clear()
