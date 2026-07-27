"""Heuristic Claude UI rate-limit detection."""

from __future__ import annotations

import re
from typing import Optional

from config import Config


def is_rate_limited(text: str) -> bool:
    if not text or not text.strip():
        return False
    lower = text.lower()
    for phrase in Config.RATE_LIMIT_PHRASES:
        if phrase.lower() in lower:
            if Config.DEBUG_RATE_LIMIT:
                print(f"[rate_limit] matched phrase: {phrase!r}")
            return True
    return False


def rate_limit_error_response_text(text: str) -> Optional[str]:
    if is_rate_limited(text):
        return text
    return None
