import asyncio
import json

from app.core.request_limits import RequestBodyLimitMiddleware


async def invoke_middleware(messages, headers=(), scope_type="http", limit=10):
    seen = {"status": None, "body": b"", "app_body": b""}
    queue = iter(messages)

    async def receive():
        return next(queue)

    async def send(message):
        if message["type"] == "http.response.start":
            seen["status"] = message["status"]
        elif message["type"] == "http.response.body":
            seen["body"] += message.get("body", b"")

    async def app(scope, app_receive, app_send):
        if scope["type"] != "http":
            seen["passed_non_http"] = True
            return
        request = await app_receive()
        seen["app_body"] = request["body"]
        seen["second_message"] = (await app_receive())["type"]
        await app_send({"type": "http.response.start", "status": 200, "headers": []})
        await app_send({"type": "http.response.body", "body": b"ok"})

    middleware = RequestBodyLimitMiddleware(app, limit)
    await middleware({"type": scope_type, "headers": list(headers)}, receive, send)
    return seen


def test_rejects_oversized_content_length_before_parsing():
    result = asyncio.run(invoke_middleware([], [(b"content-length", b"11")]))
    assert result["status"] == 413
    assert json.loads(result["body"]) == {"detail": "Request body exceeds the 10-byte limit."}


def test_rejects_streamed_body_when_actual_bytes_exceed_limit():
    result = asyncio.run(invoke_middleware([
        {"type": "http.request", "body": b"123456", "more_body": True},
        {"type": "http.request", "body": b"78901", "more_body": False},
    ]))
    assert result["status"] == 413


def test_accepts_body_at_limit_and_replays_to_handler():
    result = asyncio.run(invoke_middleware([
        {"type": "http.request", "body": b"12345", "more_body": True},
        {"type": "http.request", "body": b"67890", "more_body": False},
    ]))
    assert result["status"] == 200
    assert result["app_body"] == b"1234567890"
    assert result["second_message"] == "http.request"


def test_accepts_content_length_equal_to_limit():
    result = asyncio.run(invoke_middleware([
        {"type": "http.request", "body": b"1234567890", "more_body": False},
    ], [(b"content-length", b"10")]))
    assert result["status"] == 200


def test_non_http_scope_passes_through():
    result = asyncio.run(invoke_middleware([], scope_type="lifespan"))
    assert result["passed_non_http"] is True


def test_ignores_invalid_length_and_handles_disconnect():
    result = asyncio.run(invoke_middleware([
        {"type": "http.disconnect"},
    ], [(b"content-length", b"invalid")]))
    assert result["status"] == 200
    assert result["app_body"] == b""
    assert result["second_message"] == "http.disconnect"
