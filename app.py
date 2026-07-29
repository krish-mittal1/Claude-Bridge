import asyncio
import json
import time
from contextlib import asynccontextmanager
from typing import Any, List, Optional, Union

from fastapi import FastAPI, Header, Request
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.middleware.base import BaseHTTPMiddleware

from config import Config
from profile_manager import ProfileManager, list_profile_ids, sanitize_profile_id
from rate_limit import is_rate_limited

manager: Optional[ProfileManager] = None

# Exempted paths that never require an API key (even when PROXY_API_KEY is set)
_AUTH_EXEMPT = {"/", "/health"}


class ApiKeyMiddleware(BaseHTTPMiddleware):
    """Optional bearer-token gate.  Inactive when PROXY_API_KEY is empty."""

    async def dispatch(self, request: Request, call_next):
        if not Config.PROXY_API_KEY or request.url.path in _AUTH_EXEMPT:
            return await call_next(request)
        auth = request.headers.get("Authorization", "")
        if auth != f"Bearer {Config.PROXY_API_KEY}":
            return JSONResponse(
                status_code=401,
                content={"error": {"message": "Invalid or missing API key", "type": "auth_error"}},
            )
        return await call_next(request)


def build_mock_completion(prompt: str) -> dict:
    prompt_text = str(prompt or "Hello").strip() or "Hello"
    response_text = (
        f"Mock response from Claude Free Proxy. You asked: {prompt_text}\n\n"
        "Browser automation is unavailable, so this is a fallback response."
    )
    return build_completion(response_text)


def build_completion(content: str, model: str = "claude-3-sonnet") -> dict:
    return {
        "id": f"chatcmpl-{int(time.time())}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
        },
    }


def extract_text_content(content: Union[str, list, dict, None]) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, dict):
        if content.get("type") == "text":
            return str(content.get("text") or "")
        return str(content.get("text") or content.get("content") or "")
    if isinstance(content, list):
        parts: List[str] = []
        for item in content:
            text = extract_text_content(item)
            if text:
                parts.append(text)
        return "\n".join(parts)
    return str(content)


def format_messages_for_claude(messages: List[dict]) -> str:
    blocks: List[str] = []
    for message in messages:
        role = (message.get("role") or "user").strip().lower()
        text = extract_text_content(message.get("content")).strip()
        if not text:
            continue
        if role == "system":
            blocks.append(f"[System]\n{text}")
        elif role == "assistant":
            blocks.append(f"[Assistant]\n{text}")
        elif role == "tool":
            blocks.append(f"[Tool]\n{text}")
        else:
            blocks.append(f"[User]\n{text}")
    return "\n\n".join(blocks).strip()


def unavailable_response(detail: str) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={
            "error": {
                "message": detail,
                "type": "proxy_unavailable",
                "code": "claude_not_ready",
            }
        },
    )


def resolve_profile_id(body: dict, header: Optional[str]) -> str:
    raw = body.get("claude_profile_id") or header or Config.DEFAULT_PROFILE_ID
    return sanitize_profile_id(str(raw))


def handle_claude_response(response: str, prompt: str, model: str):
    if response.startswith("Error: Rate limited:") or (
        not response.startswith("Error:") and is_rate_limited(response)
    ):
        msg = response.replace("Error: Rate limited: ", "", 1)
        if Config.DEBUG_RATE_LIMIT:
            print(f"[rate_limit] response snippet: {msg[:300]}")
        return JSONResponse(
            status_code=429,
            content={
                "error": {
                    "message": msg[:2000],
                    "type": "rate_limit",
                    "code": "claude_rate_limited",
                }
            },
        )
    if response.startswith("Error:"):
        if Config.MOCK_FALLBACK:
            return build_mock_completion(prompt)
        return JSONResponse(
            status_code=502,
            content={
                "error": {
                    "message": response,
                    "type": "proxy_error",
                    "code": "claude_send_failed",
                }
            },
        )
    if response == "No response received":
        return JSONResponse(
            status_code=504,
            content={
                "error": {
                    "message": "Timed out waiting for Claude UI response.",
                    "type": "timeout",
                    "code": "no_response",
                }
            },
        )
    return build_completion(response, model=model)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global manager
    print("Starting Claude Free Proxy...")
    manager = ProfileManager()
    try:
        await manager.init_profile(Config.DEFAULT_PROFILE_ID, wait_for_login=False)
        print(f"Server listening on http://127.0.0.1:{Config.PORT}")
        print("Log in in the Playwright Chromium window if needed.")
    except Exception as e:
        print(f"[warning] Browser could not launch at startup: {e}")
        print("Proxy will still serve — a browser opens on the first request.")
    print("Keep this terminal running!")
    yield
    if manager:
        await manager.close_all()


app = FastAPI(lifespan=lifespan)
app.add_middleware(ApiKeyMiddleware)

@app.get("/")
async def root():
    ready = False
    if manager:
        try:
            ready = await manager.get_ready(Config.DEFAULT_PROFILE_ID)
        except Exception:
            pass
    return {
        "status": "ok",
        "service": "Claude Free Proxy",
        "ready": ready,
        "default_profile": Config.DEFAULT_PROFILE_ID,
    }


@app.get("/health")
async def health():
    ready = False
    if manager:
        try:
            ready = await manager.get_ready(Config.DEFAULT_PROFILE_ID)
        except Exception:
            pass
    return {
        "status": "healthy" if ready else "degraded",
        "ready": ready,
    }


@app.get("/health/selectors")
async def health_selectors():
    """
    Probe whether the configured CSS/ARIA selectors still match the live Claude.ai DOM.
    Use this to detect when the Claude.ai UI has changed and broken the proxy.
    """
    if not manager:
        return JSONResponse(
            status_code=503,
            content={"ok": False, "detail": "manager not started"},
        )
    try:
        result = await manager.probe_selectors(Config.DEFAULT_PROFILE_ID)
        return result
    except Exception as exc:
        return JSONResponse(
            status_code=500,
            content={"ok": False, "detail": str(exc)},
        )


@app.get("/profiles")
async def profiles_list():
    return {"profiles": list_profile_ids()}


@app.get("/profiles/{profile_id}")
async def profile_status(profile_id: str):
    try:
        pid = sanitize_profile_id(profile_id)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    ready = False
    if manager:
        ready = await manager.get_ready(pid)
    return {"profile_id": pid, "ready": ready}


@app.post("/profiles/{profile_id}/init")
async def profile_init(profile_id: str):
    if not manager:
        return JSONResponse(status_code=503, content={"error": "Manager not started"})
    try:
        pid = sanitize_profile_id(profile_id)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    await manager.init_profile(pid, wait_for_login=False)
    ready = await manager.get_ready(pid)
    return {
        "profile_id": pid,
        "ready": ready,
        "message": "Complete login in the Playwright browser if not ready yet.",
    }


@app.get("/v1/models")
async def list_models():
    return {
        "object": "list",
        "data": [
            {"id": "claude-3-sonnet", "object": "model", "created": 0, "owned_by": "anthropic"},
            {"id": "claude-sonnet", "object": "model", "created": 0, "owned_by": "anthropic"},
        ],
    }


def _sse_chunk(
    delta: Optional[dict] = None,
    *,
    finish: bool = False,
    model: str = "claude-3-sonnet",
) -> str:
    payload: dict[str, Any] = {
        "id": f"chatcmpl-{int(time.time())}",
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": model,
        "choices": [
            {
                "index": 0,
                "delta": delta if delta is not None else {},
                "finish_reason": "stop" if finish else None,
            }
        ],
    }
    return f"data: {json.dumps(payload)}\n\n"


@app.post("/v1/chat/completions")
async def chat_completion(
    request: Request,
    x_claude_profile: Optional[str] = Header(default=None, alias="X-Claude-Profile"),
):
    try:
        body = await request.json()
        messages = body.get("messages", [])
        stream = bool(body.get("stream", False))
        model = body.get("model") or "claude-3-sonnet"
        profile_id = resolve_profile_id(body, x_claude_profile)

        if not messages:
            return JSONResponse(status_code=400, content={"error": "No messages"})

        prompt = format_messages_for_claude(messages)
        if not prompt:
            return JSONResponse(status_code=400, content={"error": "No user message"})

        if not manager:
            return unavailable_response("Browser manager not started")

        # Ensure a browser session exists for this profile (health checks never launch).
        await manager.init_profile(profile_id, wait_for_login=False)
        ready = await manager.get_ready(profile_id)
        if not ready:
            if Config.MOCK_FALLBACK:
                completion = build_mock_completion(prompt)
                if stream:
                    async def mock_stream():
                        text = completion["choices"][0]["message"]["content"]
                        yield _sse_chunk({"role": "assistant"}, model=model)
                        yield _sse_chunk({"content": text}, model=model)
                        yield _sse_chunk({}, finish=True, model=model)
                        yield "data: [DONE]\n\n"

                    return StreamingResponse(mock_stream(), media_type="text/event-stream")
                return completion
            return unavailable_response(
                f"Claude profile {profile_id!r} not ready. POST /profiles/{profile_id}/init "
                "and log in in the browser."
            )

        if stream:
            async def event_stream():
                yield _sse_chunk({"role": "assistant"}, model=model)
                full = ""
                try:
                    async for delta in manager.stream_message(profile_id, prompt):
                        if delta.startswith("Error:") and not full:
                            yield _sse_chunk({"content": delta}, model=model)
                            yield _sse_chunk({}, finish=True, model=model)
                            yield "data: [DONE]\n\n"
                            return
                        full += delta
                        yield _sse_chunk({"content": delta}, model=model)
                    if not full:
                        yield _sse_chunk({"content": "No response received"}, model=model)
                    yield _sse_chunk({}, finish=True, model=model)
                    yield "data: [DONE]\n\n"
                except Exception as exc:
                    yield _sse_chunk({"content": f"Error: {exc}"}, model=model)
                    yield _sse_chunk({}, finish=True, model=model)
                    yield "data: [DONE]\n\n"

            return StreamingResponse(event_stream(), media_type="text/event-stream")

        response = await manager.send_message(profile_id, prompt)
        result = handle_claude_response(response, prompt, model)
        return result

    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    except Exception as e:
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.post("/reset")
async def reset(x_claude_profile: Optional[str] = Header(default=None, alias="X-Claude-Profile")):
    if not manager:
        return JSONResponse(status_code=503, content={"status": "error", "detail": "Not started"})
    pid = sanitize_profile_id(x_claude_profile or Config.DEFAULT_PROFILE_ID)
    await manager.reset(pid)
    ready = await manager.get_ready(pid)
    return {"status": "reset", "profile_id": pid, "ready": ready}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host=Config.HOST, port=Config.PORT, reload=False)
