import os
from dotenv import load_dotenv

load_dotenv()


class Config:
    """Runtime configuration loaded from the environment and .env file."""

    # Network
    HOST = os.getenv("HOST", "127.0.0.1")  # bind to loopback; set 0.0.0.0 to expose LAN
    PORT = int(os.getenv("PORT", "8010"))
    # Optional API key for all non-health endpoints.  Leave empty to disable.
    PROXY_API_KEY = os.getenv("PROXY_API_KEY", "")

    HEADLESS = os.getenv("HEADLESS", "False").lower() == "true"
    TIMEOUT = int(os.getenv("TIMEOUT", "120"))
    LOGIN_TIMEOUT = int(os.getenv("LOGIN_TIMEOUT", "300"))
    # When true, return a fake completion if the browser is unavailable.
    # Default false so clients see real errors instead of silent mocks.
    MOCK_FALLBACK = os.getenv("MOCK_FALLBACK", "False").lower() == "true"
    STABLE_SECONDS = float(os.getenv("STABLE_SECONDS", "0.8"))
    POLL_MS = int(os.getenv("POLL_MS", "200"))
    PROFILES_DIR = os.getenv("PROFILES_DIR", "profiles")
    DEFAULT_PROFILE_ID = os.getenv("DEFAULT_PROFILE_ID", "default")
    DEBUG_RATE_LIMIT = os.getenv("DEBUG_RATE_LIMIT", "False").lower() == "true"

    # Substrings matched case-insensitively against Claude UI text (tune via env comma-list)
    _rate_env = os.getenv("RATE_LIMIT_PHRASES", "")
    RATE_LIMIT_PHRASES = (
        [p.strip() for p in _rate_env.split(",") if p.strip()]
        if _rate_env
        else [
            "rate limit",
            "message limit",
            "too many messages",
            "try again later",
            "usage limit",
            "limit reached",
            "out of messages",
            "come back later",
        ]
    )

    # Ordered fallbacks — first match wins. Update if Claude.ai changes its DOM.
    SELECTORS = {
        "chat_input": [
            "div.ProseMirror[contenteditable='true']",
            "div[contenteditable='true'][role='textbox']",
            "div[role='textbox']",
            "div[contenteditable='true'].ProseMirror",
            "[data-testid='composer-input']",
            "[data-testid='chat-input']",
            "[data-testid*='composer']",
            "div[data-lexical-editor='true']",
            "div[data-contents='true']",
            "fieldset div[contenteditable='true']",
            "div[contenteditable='true']",
            "p[data-placeholder]",
            "[aria-label*='Write' i]",
            "[aria-label*='Message' i]",
            "[aria-label*='Reply' i]",
            "textarea",
        ],
        "send_button": [
            'button[aria-label="Send Message"]',
            'button[aria-label="Send message"]',
            'button[aria-label*="Send Message" i]',
            'button[aria-label*="Send message" i]',
            'button[aria-label*="Send" i]',
            'button[data-testid="send-button"]',
            'button[data-testid*="send" i]',
            'button[type="submit"]',
            # Newer Claude UI: icon-only control next to the composer
            'fieldset button:has(svg)',
            'form button:has(svg)',
            '[class*="composer"] button:has(svg)',
        ],
        "stop_button": [
            'button[aria-label*="Stop" i]',
            'button[data-testid="stop-button"]',
        ],
        "response": [
            ".font-claude-response",
            "[data-is-streaming]",
            'div[data-testid="assistant-message"]',
            'div[data-testid*="assistant"]',
            'div[data-testid*="message"]',
            "[data-testid='assistant-message']",
            "div.font-claude-message",
            '[class*="font-claude"]',
        ],
        "login_button": [
            "text=Log in",
            "text=Sign in",
            'a[href*="login"]',
            'button:has-text("Log in")',
            'button:has-text("Sign in")',
        ],
    }
