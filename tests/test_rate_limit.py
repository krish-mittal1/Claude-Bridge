"""
Unit tests for rate-limit phrase detection.
Run with:  python -m pytest tests/ -v
"""
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from rate_limit import is_rate_limited, rate_limit_error_response_text


class TestIsRateLimited:
    # ── positive cases (built-in phrases) ────────────────────────────────

    def test_rate_limit_phrase(self):
        assert is_rate_limited("You've hit the rate limit for today.")

    def test_message_limit_phrase(self):
        assert is_rate_limited("You've reached your message limit.")

    def test_too_many_messages_phrase(self):
        assert is_rate_limited("Too many messages sent in a short time.")

    def test_try_again_later_phrase(self):
        assert is_rate_limited("Please try again later.")

    def test_usage_limit_phrase(self):
        assert is_rate_limited("Your usage limit has been reached.")

    def test_limit_reached_phrase(self):
        assert is_rate_limited("Daily limit reached.")

    def test_out_of_messages_phrase(self):
        assert is_rate_limited("You're out of messages for today.")

    def test_come_back_later_phrase(self):
        assert is_rate_limited("Come back later to chat.")

    # ── case insensitivity ───────────────────────────────────────────────

    def test_upper_case(self):
        assert is_rate_limited("RATE LIMIT EXCEEDED")

    def test_mixed_case(self):
        assert is_rate_limited("Rate Limit has been reached.")

    # ── embedded in longer text ──────────────────────────────────────────

    def test_phrase_embedded_in_long_text(self):
        long = (
            "I'm Claude, your AI assistant! "
            "Unfortunately, you've hit the message limit and can't send more right now."
        )
        assert is_rate_limited(long)

    # ── negative cases (normal responses) ───────────────────────────────

    def test_normal_response_not_limited(self):
        assert not is_rate_limited("Here is your Python code snippet:")

    def test_empty_string(self):
        assert not is_rate_limited("")

    def test_whitespace_only(self):
        assert not is_rate_limited("   \n\t  ")

    def test_none_like_empty_input(self):
        # is_rate_limited expects str; empty string path
        assert not is_rate_limited("")

    def test_partial_word_not_matched_as_phrase(self):
        # "limitations" does not contain the exact phrase "limit reached"
        assert not is_rate_limited("There are some limitations to consider.")

    # ── rate_limit_error_response_text ───────────────────────────────────

    def test_returns_text_when_limited(self):
        msg = "You've hit the rate limit."
        assert rate_limit_error_response_text(msg) == msg

    def test_returns_none_when_not_limited(self):
        assert rate_limit_error_response_text("Great response here.") is None
