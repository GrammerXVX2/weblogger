"""Transparent reverse proxy with capture.

Forwards an incoming request to the configured upstream verbatim, streams the
response back to the caller without buffering (so token streaming stays live),
and — in parallel — tees a capped copy of the request/response into a log
record that is published to the bus.
"""
from __future__ import annotations

import time
from typing import Any

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from config import settings
from logbus import bus
from metrics import extract_metrics

# Headers that must not be copied verbatim between hops.
_HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}

_client: httpx.AsyncClient | None = None


def get_client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(
            timeout=httpx.Timeout(
                settings.upstream_timeout_seconds,
                connect=settings.upstream_connect_timeout_seconds,
            ),
            limits=httpx.Limits(
                max_connections=settings.upstream_max_connections,
                max_keepalive_connections=settings.upstream_max_keepalive_connections,
            ),
            follow_redirects=False,
        )
    return _client


async def startup() -> None:
    get_client()


async def shutdown() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


def _client_ip(request: Request) -> tuple[str, str | None]:
    """Return (effective_ip, forwarded_chain). Honors X-Forwarded-For/Real-IP."""
    peer = request.client.host if request.client else "?"
    xff = request.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        return (first or peer), xff
    real = request.headers.get("x-real-ip")
    if real:
        return real.strip(), None
    return peer, None


def _request_headers(request: Request, effective_ip: str) -> dict[str, str]:
    headers = {
        k: v for k, v in request.headers.items() if k.lower() not in _HOP_BY_HOP and k.lower() != "host"
    }
    prior = request.headers.get("x-forwarded-for")
    headers["x-forwarded-for"] = f"{prior}, {effective_ip}" if prior else effective_ip
    headers.setdefault("x-forwarded-host", request.headers.get("host", ""))
    headers.setdefault("x-forwarded-proto", request.url.scheme)
    return headers


def _response_headers(upstream: httpx.Response) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for k, v in upstream.headers.items():
        kl = k.lower()
        if kl in _HOP_BY_HOP or kl == "content-length":
            continue
        out.append((k, v))
    return out


def _decode(buf: bytes, content_encoding: str) -> str:
    if content_encoding and content_encoding.lower() not in ("identity", ""):
        return f"<{content_encoding}-encoded, {len(buf)} bytes>"
    return buf.decode("utf-8", errors="replace")


async def forward(request: Request) -> Any:
    cap = settings.max_body_bytes
    method = request.method
    target = f"{settings.upstream_base_url}{request.url.path}"
    if request.url.query:
        target = f"{target}?{request.url.query}"

    effective_ip, forwarded_chain = _client_ip(request)
    req_body = await request.body()
    fwd_headers = _request_headers(request, effective_ip)

    base_entry: dict[str, Any] = {
        "ts": time.time(),
        "client_ip": effective_ip,
        "client_port": request.client.port if request.client else None,
        "forwarded_for": forwarded_chain,
        "method": method,
        "path": request.url.path,
        "query": request.url.query or "",
        "user_agent": request.headers.get("user-agent", ""),
        "request_content_type": request.headers.get("content-type", ""),
        "request_bytes": len(req_body),
        "request_truncated": len(req_body) > cap,
    }
    if settings.capture_request_body:
        base_entry["request_body"] = _decode(req_body[:cap], "")
    # Try to surface the requested model even before the response arrives.
    base_entry["model"] = _peek_model(base_entry.get("request_body", ""))

    start = time.perf_counter()
    try:
        upstream_req = get_client().build_request(method, target, headers=fwd_headers, content=req_body)
        upstream = await get_client().send(upstream_req, stream=True)
    except httpx.RequestError as exc:
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        detail = str(exc) or exc.__class__.__name__
        bus.publish(
            {
                **base_entry,
                "status": 502,
                "duration_ms": duration_ms,
                "response_content_type": "application/json",
                "response_bytes": 0,
                "response_truncated": False,
                "response_body": "",
                "metrics": {},
                "error": f"upstream connection error: {detail}",
            }
        )
        return JSONResponse(
            status_code=502,
            content={"error": "bad_gateway", "detail": f"upstream unreachable: {detail}"},
        )

    ttfb_ms = round((time.perf_counter() - start) * 1000, 1)
    content_encoding = upstream.headers.get("content-encoding", "")
    response_ct = upstream.headers.get("content-type", "")
    captured = bytearray()

    async def streamer():
        try:
            async for chunk in upstream.aiter_raw():
                if len(captured) < cap:
                    captured.extend(chunk[: cap - len(captured)])
                yield chunk
        finally:
            await upstream.aclose()
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            body_text = (
                _decode(bytes(captured), content_encoding) if settings.capture_response_body else ""
            )
            metrics = extract_metrics(response_ct, body_text)
            entry: dict[str, Any] = {
                **base_entry,
                "status": upstream.status_code,
                "duration_ms": duration_ms,
                "ttfb_ms": ttfb_ms,
                "response_content_type": response_ct,
                "response_bytes": len(captured),
                "response_truncated": len(captured) >= cap,
                "metrics": metrics,
                "stream": "ndjson" in response_ct.lower() or "event-stream" in response_ct.lower(),
            }
            if settings.capture_response_body:
                entry["response_body"] = body_text
            if upstream.status_code >= 400:
                entry["error"] = body_text[:2000]
            # Prefer the model echoed in the response, if any.
            entry["model"] = _peek_model(body_text) or base_entry.get("model")
            bus.publish(entry)

    return StreamingResponse(
        streamer(),
        status_code=upstream.status_code,
        headers=dict(_response_headers(upstream)),
        media_type=response_ct or None,
    )


def _peek_model(text: str) -> str | None:
    """Cheaply pull a ``"model": "..."`` value out of a JSON-ish body."""
    if not text:
        return None
    idx = text.find('"model"')
    if idx == -1:
        return None
    colon = text.find(":", idx)
    if colon == -1:
        return None
    q1 = text.find('"', colon)
    if q1 == -1:
        return None
    q2 = text.find('"', q1 + 1)
    if q2 == -1:
        return None
    value = text[q1 + 1 : q2].strip()
    return value or None
