"""Bound inbound HTTP request bodies before application handlers parse them."""

from starlette.responses import JSONResponse


class RequestBodyLimitMiddleware:
    """Reject HTTP bodies larger than the configured byte limit with a stable 413 response."""

    def __init__(self, app, max_body_bytes: int):
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        content_length = headers.get(b"content-length")
        if content_length:
            try:
                if int(content_length) > self.max_body_bytes:
                    await self._reject(scope, receive, send)
                    return
            except ValueError:
                pass  # malformed length is handled by the server/framework parser

        chunks = []
        body_size = 0
        disconnected = False
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                disconnected = True
                break
            chunk = message.get("body", b"")
            body_size += len(chunk)
            if body_size > self.max_body_bytes:
                await self._reject(scope, receive, send)
                return
            chunks.append(chunk)
            if not message.get("more_body", False):
                break

        pending = b"".join(chunks)
        delivered = False

        async def replay_body():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": pending, "more_body": False}
            if disconnected:
                return {"type": "http.disconnect"}
            return {"type": "http.request", "body": b"", "more_body": False}

        await self.app(scope, replay_body, send)

    async def _reject(self, scope, receive, send):
        response = JSONResponse(
            {"detail": f"Request body exceeds the {self.max_body_bytes}-byte limit."},
            status_code=413,
        )
        await response(scope, receive, send)
