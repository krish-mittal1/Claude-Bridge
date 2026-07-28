"""
Tests for ProfileManager — one browser per profile design.
Async methods are tested via asyncio.run() so no pytest-asyncio marker is needed.
"""

import asyncio
import os
import sys
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from profile_manager import ProfileManager, sanitize_profile_id


# ── helpers ─────────────────────────────────────────────────────────────────

def _fake_web(is_ready: bool = True) -> MagicMock:
    web = MagicMock()
    web.is_ready = is_ready
    web.init = AsyncMock()
    web.wait_until_ready = AsyncMock()
    web.send_message = AsyncMock(return_value="Hello from Claude")
    web.reset_conversation = AsyncMock()
    web.close = AsyncMock()
    return web


def _make_manager_with_mock(web: MagicMock) -> ProfileManager:
    """Return a ProfileManager whose ClaudeWeb is pre-seeded to avoid real browser launches."""
    manager = ProfileManager()
    manager._sessions["default"] = web
    return manager


# ── get_ready ────────────────────────────────────────────────────────────────

class TestGetReady:
    def test_returns_true_when_session_is_ready(self):
        web = _fake_web(is_ready=True)
        manager = _make_manager_with_mock(web)
        result = asyncio.run(manager.get_ready("default"))
        assert result is True

    def test_returns_false_when_session_not_ready(self):
        web = _fake_web(is_ready=False)
        manager = _make_manager_with_mock(web)
        result = asyncio.run(manager.get_ready("default"))
        assert result is False

    def test_does_not_call_send_message(self):
        web = _fake_web()
        manager = _make_manager_with_mock(web)
        asyncio.run(manager.get_ready("default"))
        web.send_message.assert_not_called()

    def test_missing_session_returns_false_without_launch(self):
        with patch("profile_manager.ClaudeWeb") as ctor:
            manager = ProfileManager()
            result = asyncio.run(manager.get_ready("ghost"))
            assert result is False
            ctor.assert_not_called()


# ── send_message ─────────────────────────────────────────────────────────────

class TestSendMessage:
    def test_delegates_to_web_send_message(self):
        web = _fake_web()
        manager = _make_manager_with_mock(web)
        result = asyncio.run(manager.send_message("default", "hello"))
        assert result == "Hello from Claude"
        web.send_message.assert_awaited_once_with("hello")

    def test_does_not_call_init_for_existing_session(self):
        web = _fake_web()
        manager = _make_manager_with_mock(web)
        asyncio.run(manager.send_message("default", "hi"))
        web.init.assert_not_called()


# ── separate sessions per profile ────────────────────────────────────────────

class TestPerProfileIsolation:
    def test_each_profile_gets_own_session(self):
        web_a = _fake_web()
        web_b = _fake_web()
        manager = ProfileManager()
        manager._sessions["alice"] = web_a
        manager._sessions["bob"] = web_b

        asyncio.run(manager.send_message("alice", "msg-a"))
        asyncio.run(manager.send_message("bob", "msg-b"))

        web_a.send_message.assert_awaited_once_with("msg-a")
        web_b.send_message.assert_awaited_once_with("msg-b")

    def test_ready_state_is_independent_per_profile(self):
        web_a = _fake_web(is_ready=True)
        web_b = _fake_web(is_ready=False)
        manager = ProfileManager()
        manager._sessions["alice"] = web_a
        manager._sessions["bob"] = web_b

        assert asyncio.run(manager.get_ready("alice")) is True
        assert asyncio.run(manager.get_ready("bob")) is False


# ── reset ────────────────────────────────────────────────────────────────────

class TestReset:
    def test_delegates_to_reset_conversation(self):
        web = _fake_web()
        manager = _make_manager_with_mock(web)
        asyncio.run(manager.reset("default"))
        web.reset_conversation.assert_awaited_once()


# ── close_all ────────────────────────────────────────────────────────────────

class TestCloseAll:
    def test_closes_all_sessions(self):
        web_a = _fake_web()
        web_b = _fake_web()
        manager = ProfileManager()
        manager._sessions["a"] = web_a
        manager._sessions["b"] = web_b

        asyncio.run(manager.close_all())

        web_a.close.assert_awaited_once()
        web_b.close.assert_awaited_once()
        assert len(manager._sessions) == 0


# ── lazy init + race ─────────────────────────────────────────────────────────

class TestLazyInit:
    def test_new_session_created_on_first_send(self):
        web = _fake_web(is_ready=True)
        with patch("profile_manager.ClaudeWeb", return_value=web), \
             patch("profile_manager.profiles_root"), \
             patch("profile_manager.migrate_legacy_session_if_needed"), \
             patch("asyncio.create_task"):
            manager = ProfileManager()
            asyncio.run(manager.send_message("newprofile", "hi"))
            web.init.assert_awaited_once()
            web.send_message.assert_awaited_once_with("hi")

    def test_failed_init_not_cached(self):
        web = _fake_web()
        web.init = AsyncMock(side_effect=RuntimeError("browser crash"))
        with patch("profile_manager.ClaudeWeb", return_value=web), \
             patch("profile_manager.profiles_root"), \
             patch("profile_manager.migrate_legacy_session_if_needed"):
            manager = ProfileManager()
            try:
                asyncio.run(manager.send_message("failprofile", "x"))
            except RuntimeError:
                pass
            assert "failprofile" not in manager._sessions

    def test_concurrent_first_create_launches_once(self):
        web = _fake_web(is_ready=True)
        started = asyncio.Event()
        release = asyncio.Event()

        async def slow_init(*_a, **_k):
            started.set()
            await release.wait()

        web.init = AsyncMock(side_effect=slow_init)

        async def run():
            # Do not patch asyncio.create_task — this test needs real tasks, and
            # wait_until_ready is already an AsyncMock so the background task is cheap.
            with patch("profile_manager.ClaudeWeb", return_value=web), \
                 patch("profile_manager.profiles_root"), \
                 patch("profile_manager.migrate_legacy_session_if_needed"):
                manager = ProfileManager()
                t1 = asyncio.create_task(manager.send_message("race", "a"))
                await started.wait()
                t2 = asyncio.create_task(manager.send_message("race", "b"))
                # Give t2 a chance to block on the lock
                await asyncio.sleep(0.05)
                release.set()
                await asyncio.gather(t1, t2)
                assert web.init.await_count == 1
                assert web.send_message.await_count == 2

        asyncio.run(run())
