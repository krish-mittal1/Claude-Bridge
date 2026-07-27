"""
Unit tests for message formatting, completion building, and profile ID validation.
Run with:  python -m pytest tests/ -v
"""
import sys
import os

# Allow imports from parent directory
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from app import (
    extract_text_content,
    format_messages_for_claude,
    build_completion,
    build_mock_completion,
    handle_claude_response,
)
from profile_manager import sanitize_profile_id


# ── extract_text_content ───────────────────────────────────────────────────

class TestExtractTextContent:
    def test_none_returns_empty(self):
        assert extract_text_content(None) == ""

    def test_plain_string(self):
        assert extract_text_content("hello") == "hello"

    def test_dict_with_text_key(self):
        assert extract_text_content({"type": "text", "text": "hi"}) == "hi"

    def test_dict_with_content_fallback(self):
        assert extract_text_content({"content": "world"}) == "world"

    def test_empty_dict_returns_empty(self):
        assert extract_text_content({}) == ""

    def test_list_of_strings_joined(self):
        parts = [{"type": "text", "text": "a"}, {"type": "text", "text": "b"}]
        assert extract_text_content(parts) == "a\nb"

    def test_list_skips_empty_items(self):
        parts = [{"type": "text", "text": "a"}, {"type": "text", "text": ""}]
        assert extract_text_content(parts) == "a"

    def test_int_coerced_to_str(self):
        result = extract_text_content(42)
        assert result == "42"


# ── format_messages_for_claude ─────────────────────────────────────────────

class TestFormatMessagesForClaude:
    def test_single_user_message(self):
        msgs = [{"role": "user", "content": "hello"}]
        result = format_messages_for_claude(msgs)
        assert result == "[User]\nhello"

    def test_system_role_prefixed(self):
        msgs = [{"role": "system", "content": "Be helpful."}]
        result = format_messages_for_claude(msgs)
        assert result == "[System]\nBe helpful."

    def test_assistant_role_prefixed(self):
        msgs = [{"role": "assistant", "content": "Sure!"}]
        result = format_messages_for_claude(msgs)
        assert result == "[Assistant]\nSure!"

    def test_tool_role_prefixed(self):
        msgs = [{"role": "tool", "content": "result"}]
        result = format_messages_for_claude(msgs)
        assert result == "[Tool]\nresult"

    def test_multi_message_conversation(self):
        msgs = [
            {"role": "system", "content": "You are a helper."},
            {"role": "user", "content": "Hi"},
            {"role": "assistant", "content": "Hello!"},
        ]
        result = format_messages_for_claude(msgs)
        assert "[System]\nYou are a helper." in result
        assert "[User]\nHi" in result
        assert "[Assistant]\nHello!" in result

    def test_empty_content_messages_skipped(self):
        msgs = [
            {"role": "user", "content": ""},
            {"role": "user", "content": "real"},
        ]
        result = format_messages_for_claude(msgs)
        assert result == "[User]\nreal"

    def test_empty_messages_list(self):
        assert format_messages_for_claude([]) == ""

    def test_missing_role_defaults_to_user(self):
        msgs = [{"content": "hello"}]
        result = format_messages_for_claude(msgs)
        assert result == "[User]\nhello"


# ── build_completion ───────────────────────────────────────────────────────

class TestBuildCompletion:
    def test_structure(self):
        result = build_completion("test content")
        assert result["object"] == "chat.completion"
        assert result["choices"][0]["message"]["content"] == "test content"
        assert result["choices"][0]["message"]["role"] == "assistant"
        assert result["choices"][0]["finish_reason"] == "stop"

    def test_default_model(self):
        result = build_completion("x")
        assert result["model"] == "claude-3-sonnet"

    def test_custom_model(self):
        result = build_completion("x", model="claude-opus")
        assert result["model"] == "claude-opus"

    def test_usage_zeros(self):
        result = build_completion("x")
        usage = result["usage"]
        assert usage["prompt_tokens"] == 0
        assert usage["completion_tokens"] == 0
        assert usage["total_tokens"] == 0


# ── build_mock_completion ──────────────────────────────────────────────────

class TestBuildMockCompletion:
    def test_contains_prompt(self):
        result = build_mock_completion("What is Python?")
        text = result["choices"][0]["message"]["content"]
        assert "What is Python?" in text

    def test_fallback_for_empty_prompt(self):
        result = build_mock_completion("")
        text = result["choices"][0]["message"]["content"]
        assert "Hello" in text


# ── handle_claude_response ─────────────────────────────────────────────────

class TestHandleClaudeResponse:
    def test_success_returns_completion(self):
        result = handle_claude_response("Great answer!", "prompt", "claude-3-sonnet")
        assert result["choices"][0]["message"]["content"] == "Great answer!"

    def test_error_prefix_returns_502(self):
        result = handle_claude_response("Error: something broke", "prompt", "claude-3-sonnet")
        assert result.status_code == 502

    def test_no_response_returns_504(self):
        result = handle_claude_response("No response received", "prompt", "claude-3-sonnet")
        assert result.status_code == 504

    def test_rate_limited_prefix_returns_429(self):
        result = handle_claude_response(
            "Error: Rate limited: You've hit the rate limit.", "prompt", "claude-3-sonnet"
        )
        assert result.status_code == 429

    def test_rate_limited_phrase_in_body_returns_429(self):
        result = handle_claude_response(
            "Sorry, you've hit the message limit.", "prompt", "claude-3-sonnet"
        )
        assert result.status_code == 429


# ── sanitize_profile_id ────────────────────────────────────────────────────

class TestSanitizeProfileId:
    def test_valid_alphanumeric(self):
        assert sanitize_profile_id("default") == "default"

    def test_valid_with_hyphen_and_underscore(self):
        assert sanitize_profile_id("work-account_2") == "work-account_2"

    def test_strips_surrounding_whitespace(self):
        assert sanitize_profile_id("  default  ") == "default"

    def test_empty_string_raises(self):
        with pytest.raises(ValueError):
            sanitize_profile_id("")

    def test_slash_raises(self):
        with pytest.raises(ValueError):
            sanitize_profile_id("../../etc/passwd")

    def test_starts_with_special_char_raises(self):
        with pytest.raises(ValueError):
            sanitize_profile_id("-invalid")

    def test_too_long_raises(self):
        with pytest.raises(ValueError):
            sanitize_profile_id("a" * 65)

    def test_64_chars_ok(self):
        pid = "a" * 64
        assert sanitize_profile_id(pid) == pid
