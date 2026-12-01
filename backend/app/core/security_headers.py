"""Browser security headers for every API response.

The web container (nginx) and Vercel already add these to the pages they serve, but the API is also reachable directly
(Render, or port 8000 locally), and those responses used to carry none. Headers a route sets itself are never overwritten.

The `Server: uvicorn` header is added by uvicorn below the ASGI layer, so it cannot be removed here; start uvicorn with
`--no-server-header` (the Dockerfile does).
"""
from starlette.datastructures import MutableHeaders

BASE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
}
# The API only returns JSON, redirects and event streams, so nothing it sends may load or be framed.
API_CSP = "default-src 'none'; frame-ancestors 'none'"
HSTS = "max-age=31536000; includeSubDomains"
# Swagger UI and ReDoc (ENABLE_DOCS, development only) load scripts and styles from a CDN and run inline code.
DOCS_PATHS = frozenset({"/docs", "/docs/oauth2-redirect", "/redoc"})


class SecurityHeadersMiddleware:
    """Pure ASGI, so streaming (SSE) responses are not buffered. Add it last so it is the outermost middleware and also
    covers CORS preflights and the 413 from the request-size limit."""

    def __init__(self, app, hsts: bool = False, csp_exempt_paths: frozenset[str] = DOCS_PATHS):
        self.app = app
        self.csp_exempt_paths = csp_exempt_paths
        self.defaults = dict(BASE_HEADERS)
        if hsts:                       # only meaningful over https; the caller passes COOKIE_SECURE
            self.defaults["Strict-Transport-Security"] = HSTS

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        defaults = dict(self.defaults)
        if scope.get("path") not in self.csp_exempt_paths:
            defaults["Content-Security-Policy"] = API_CSP

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in defaults.items():
                    if name not in headers:
                        headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)
