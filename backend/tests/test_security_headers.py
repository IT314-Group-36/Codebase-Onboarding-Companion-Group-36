"""HTTP security headers on API responses (NFT SRV-03 / SEC-04, defect DEF-008).

These need no database: they use the real app for /health and error paths, and tiny throwaway apps for the middleware's
own rules (HSTS only over https, no overriding of a route's headers, no strict CSP on the dev-only API docs).
"""
import re
from pathlib import Path

import httpx
import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

from app.core.security_headers import API_CSP, BASE_HEADERS, HSTS, SecurityHeadersMiddleware
from app.main import app

BACKEND = Path(__file__).resolve().parent.parent
ROOT = BACKEND.parent


def real_client():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


def assert_secure(response):
    for name, value in BASE_HEADERS.items():
        assert response.headers.get(name) == value, f"{name} -> {response.headers.get(name)!r}"
    assert response.headers.get("content-security-policy") == API_CSP
    assert "x-powered-by" not in response.headers


def tiny_app(*, hsts=False, routes=None):
    async def ok(request):
        return JSONResponse({"ok": True})

    async def custom(request):
        return JSONResponse({}, headers={"X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "default-src 'self'"})

    routes = routes or [Route("/health", ok), Route("/docs", ok), Route("/redoc", ok), Route("/custom", custom)]
    wrapped = Starlette(routes=routes)
    wrapped.add_middleware(SecurityHeadersMiddleware, hsts=hsts)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=wrapped), base_url="http://t")


async def test_health_carries_every_security_header():
    async with real_client() as c:
        r = await c.get("/health")
    assert r.status_code == 200
    assert_secure(r)
    assert r.headers["x-content-type-options"] == "nosniff"      # the header SRV-03 / SEC-04 found missing


@pytest.mark.parametrize("method,path,kwargs,status", [
    ("GET", "/no-such-route", {}, 404),                             # router 404
    ("GET", "/repos", {}, 401),                                     # auth failure
    ("POST", "/repos", {"json": {"url": 5}}, 401),                  # rejected before validation
    ("GET", "/auth/me", {}, 401),
    ("OPTIONS", "/repos", {"headers": {"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"}}, 200),  # CORS preflight
])
async def test_error_and_preflight_responses_are_covered_too(method, path, kwargs, status):
    async with real_client() as c:
        r = await c.request(method, path, **kwargs)
    assert r.status_code == status
    assert_secure(r)


async def test_the_request_size_limit_413_is_covered_too():
    from app.core.config import get_settings
    big = "x" * (get_settings().max_request_body_bytes + 1)
    async with real_client() as c:
        r = await c.post("/repos", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 413
    assert_secure(r)


async def test_hsts_is_only_sent_when_served_over_https():
    async with tiny_app(hsts=False) as c:
        assert "strict-transport-security" not in (await c.get("/health")).headers
    async with tiny_app(hsts=True) as c:
        assert (await c.get("/health")).headers["strict-transport-security"] == HSTS


async def test_the_real_app_follows_cookie_secure():
    """main.py passes COOKIE_SECURE through, so production (COOKIE_SECURE=true) gets HSTS and local http does not."""
    from app.core.config import get_settings
    async with real_client() as c:
        r = await c.get("/health")
    assert ("strict-transport-security" in r.headers) == get_settings().cookie_secure


async def test_headers_a_route_sets_itself_are_kept():
    async with tiny_app() as c:
        r = await c.get("/custom")
    assert r.headers["x-frame-options"] == "SAMEORIGIN"
    assert r.headers["content-security-policy"] == "default-src 'self'"
    assert r.headers["x-content-type-options"] == "nosniff"        # the rest are still filled in
    assert r.headers.get_list("x-frame-options") == ["SAMEORIGIN"]  # never duplicated


async def test_api_docs_pages_are_exempt_from_the_strict_csp_but_not_the_other_headers():
    """Swagger UI / ReDoc (ENABLE_DOCS) would be blank under `default-src 'none'`."""
    async with tiny_app() as c:
        for path in ("/docs", "/redoc"):
            r = await c.get(path)
            assert "content-security-policy" not in r.headers
            assert r.headers["x-content-type-options"] == "nosniff"
        assert (await c.get("/health")).headers["content-security-policy"] == API_CSP


async def test_streaming_responses_are_not_buffered_by_the_middleware():
    from starlette.responses import StreamingResponse

    async def stream(request):
        async def gen():
            for part in (b"data: 1\n\n", b"data: 2\n\n"):
                yield part
        return StreamingResponse(gen(), media_type="text/event-stream")

    async with tiny_app(routes=[Route("/s", stream)]) as c:
        r = await c.get("/s")
    assert r.text == "data: 1\n\ndata: 2\n\n"
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["content-type"].startswith("text/event-stream")


async def test_non_http_scopes_pass_straight_through():
    seen = []

    async def inner(scope, receive, send):
        seen.append(scope["type"])

    await SecurityHeadersMiddleware(inner)({"type": "lifespan"}, None, None)
    assert seen == ["lifespan"]


# ---- the Server header comes from uvicorn, below the ASGI layer: guard the start commands instead ----

def test_every_uvicorn_start_command_hides_the_server_header():
    sources = {"backend/Dockerfile": BACKEND / "Dockerfile", "docker-compose.dev.yml": ROOT / "docker-compose.dev.yml"}
    for name, path in sources.items():
        commands = [line for line in path.read_text().splitlines() if "uvicorn app.main:app" in line and not line.lstrip().startswith("#")]
        assert commands, f"no uvicorn command found in {name}"
        assert all("--no-server-header" in line for line in commands), f"{name} would send 'Server: uvicorn'"


def test_nginx_hides_its_version_and_does_not_duplicate_the_apis_headers():
    conf = (ROOT / "frontend" / "nginx.conf").read_text()
    assert re.search(r"^\s*server_tokens\s+off;", conf, re.M)
    api_block = conf[conf.index("location /api/"):conf.index("location /assets/")]
    for header in BASE_HEADERS:
        assert f"proxy_hide_header {header};" in api_block, f"{header} would be sent twice through /api/"
