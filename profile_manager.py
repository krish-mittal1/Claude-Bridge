"""Multi-profile Claude browser sessions with per-profile locks."""

from __future__ import annotations

import asyncio
import re
from collections import defaultdict
from pathlib import Path
from typing import Dict, Optional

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
    One Playwright browser; switches cookie profile on demand.
    Per-profile locks serialize requests; a global lock serializes profile switches.
    """

    def __init__(self) -> None:
        self._sessions: Dict[str, ClaudeWeb] = {}
        self._profile_locks: Dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._switch_lock = asyncio.Lock()
        self._active_profile_id: Optional[str] = None
        self._browser_started = False

    def _lock_for(self, profile_id: str) -> asyncio.Lock:
        return self._profile_locks[profile_id]

    async def _ensure_browser(self) -> ClaudeWeb:
        default_id = Config.DEFAULT_PROFILE_ID
        if default_id not in self._sessions:
            self._sessions[default_id] = ClaudeWeb(profile_id=default_id)
        web = self._sessions[default_id]
        if not self._browser_started:
            await web.init(wait_for_login=False)
            self._browser_started = True
            asyncio.create_task(web.wait_until_ready())
        return web

    async def _activate_profile(self, profile_id: str) -> ClaudeWeb:
        profile_id = sanitize_profile_id(profile_id)
        (profiles_root() / profile_id).mkdir(parents=True, exist_ok=True)
        migrate_legacy_session_if_needed()

        async with self._switch_lock:
            web = await self._ensure_browser()
            if self._active_profile_id == profile_id:
                return web

            await web.switch_profile(profile_id)
            self._active_profile_id = profile_id
            return web

    async def init_profile(self, profile_id: str, *, wait_for_login: bool = False) -> ClaudeWeb:
        profile_id = sanitize_profile_id(profile_id)
        (profiles_root() / profile_id).mkdir(parents=True, exist_ok=True)
        async with self._lock_for(profile_id):
            web = await self._activate_profile(profile_id)
            if wait_for_login:
                await web.wait_until_ready()
            return web

    async def get_ready(self, profile_id: str) -> bool:
        profile_id = sanitize_profile_id(profile_id)
        async with self._lock_for(profile_id):
            web = await self._activate_profile(profile_id)
            return web.is_ready

    async def send_message(self, profile_id: str, prompt: str) -> str:
        profile_id = sanitize_profile_id(profile_id)
        async with self._lock_for(profile_id):
            web = await self._activate_profile(profile_id)
            return await web.send_message(prompt)

    async def stream_message(self, profile_id: str, prompt: str):
        profile_id = sanitize_profile_id(profile_id)
        async with self._lock_for(profile_id):
            web = await self._activate_profile(profile_id)
            async for chunk in web.stream_message(prompt):
                yield chunk

    async def reset(self, profile_id: str) -> None:
        profile_id = sanitize_profile_id(profile_id)
        async with self._lock_for(profile_id):
            web = await self._activate_profile(profile_id)
            await web.reset_conversation()

    async def close_all(self) -> None:
        for web in self._sessions.values():
            await web.close()
        self._sessions.clear()
        self._browser_started = False
