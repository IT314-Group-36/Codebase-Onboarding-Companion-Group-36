import asyncio
import json

import httpx
from starlette.requests import Request
from starlette.responses import StreamingResponse

from app.core.request_limits import RequestBodyLimitMiddleware


async def invoke_middleware(messages, headers=(), scope_type="http", limit=10):
    seen = {"status": None, "body": b"", "app_body": None}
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
        {"type": "http.disconnect"},
    ]))
    assert result["status"] == 200
    assert result["app_body"] == b"1234567890"
    assert result["second_message"] == "http.disconnect"


def test_accepts_content_length_equal_to_limit():
    result = asyncio.run(invoke_middleware([
        {"type": "http.request", "body": b"1234567890", "more_body": False},
        {"type": "http.disconnect"},
    ], [(b"content-length", b"10")]))
    assert result["status"] == 200


def test_non_http_scope_passes_through():
    result = asyncio.run(invoke_middleware([], scope_type="lifespan"))
    assert result["passed_non_http"] is True


def test_does_not_call_handler_if_client_disconnects_mid_body():
    result = asyncio.run(invoke_middleware([
        {"type": "http.request", "body": b"partial", "more_body": True},
        {"type": "http.disconnect"},
    ]))
    assert result["status"] is None
    assert result["app_body"] is None


def test_checks_actual_body_if_content_length_is_invalid():
    result = asyncio.run(invoke_middleware([
        {"type": "http.request", "body": b"ok", "more_body": False},
        {"type": "http.disconnect"},
    ], [(b"content-length", b"invalid")]))
    assert result["status"] == 200
    assert result["app_body"] == b"ok"


async def test_request_body_limit_preserves_streaming_responses():
    async def app(scope, receive, send):
        body = await Request(scope, receive).body()

        async def events():
            await asyncio.sleep(0)
            yield b"data: " + body + b"\n\n"
            yield b"data: done\n\n"

        async def receive_disconnect():
            message = await receive()
            # Fail fast if middleware feeds the listener empty request messages forever.
            assert message["type"] == "http.disconnect"
            return message

        response = StreamingResponse(events(), media_type="text/event-stream")
        await response(scope, receive_disconnect, send)

    transport = httpx.ASGITransport(app=RequestBodyLimitMiddleware(app, max_body_bytes=10))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await asyncio.wait_for(client.post("/stream", content=b"hello"), timeout=2)

    assert response.status_code == 200
    assert response.text == "data: hello\n\ndata: done\n\n"
