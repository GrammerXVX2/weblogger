"""WebLogger — a transparent logging gateway for the liteProxy upstream.

Run:
    uvicorn app:app --host 0.0.0.0 --port 9180

Point your LLM clients at this service instead of the proxy. Every request is
forwarded upstream unchanged and mirrored, live, to the dashboard at
``GET {DASHBOARD_PATH}`` (default ``/logger``).
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

import proxy
from config import settings
from logbus import bus
from upstream_load import probe as load_probe

WEB_DIR = Path(__file__).resolve().parent / "web"
INDEX_HTML = WEB_DIR / "index.html"
ASSETS_DIR = WEB_DIR / "assets"
DASH = settings.dashboard_path


@asynccontextmanager
async def lifespan(app: FastAPI):
    await proxy.startup()
    await bus.start()
    # Очередь движка рассылается отдельно от записей: её надо видеть и когда
    # трафика нет, а обычная рассылка в это время молчит.
    load_probe.configure(
        targets=settings.load_probe_targets,
        interval_seconds=settings.load_probe_interval_seconds,
        on_update=lambda snap: bus.broadcast({"type": "load", "load": snap}),
    )
    await load_probe.start()
    yield
    await load_probe.stop()
    await bus.stop()
    await proxy.shutdown()


app = FastAPI(
    title="WebLogger",
    description="Transparent real-time request logger / inspector for the liteProxy upstream.",
    version="1.0.0",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


# ─── Dashboard ──────────────────────────────────────────────────────────────


_MISSING_BUILD = (
    "<h2>WebLogger UI is not built.</h2>"
    "<p>Run <code>cd frontend &amp;&amp; npm install &amp;&amp; npm run build</code> "
    "(the Docker image does this automatically).</p>"
)


def _render_dashboard() -> str:
    """Serve the built SPA, injecting the dashboard base path for the client."""
    if not INDEX_HTML.exists():
        return _MISSING_BUILD
    html = INDEX_HTML.read_text(encoding="utf-8")
    # Legacy single-file template used a literal token.
    html = html.replace("__DASHBOARD_PATH__", DASH)
    # Tell the SPA where it is mounted so it can build WS/API URLs.
    inject = f'<script>window.__DASHBOARD_PATH__="{DASH}";</script>'
    if "window.__DASHBOARD_PATH__" not in html:
        html = html.replace("<head>", "<head>" + inject, 1)
    return html


async def dashboard_redirect(_: Request) -> RedirectResponse:
    # Relative asset URLs require the trailing slash.
    return RedirectResponse(url=f"{DASH}/")


async def dashboard(_: Request) -> HTMLResponse:
    return HTMLResponse(_render_dashboard())


async def healthz(_: Request) -> JSONResponse:
    return JSONResponse({"status": "ok", **bus.stats()})


async def get_config(_: Request) -> JSONResponse:
    return JSONResponse(bus.config())


async def set_config(request: Request) -> JSONResponse:
    try:
        data = await request.json()
    except Exception:
        data = {}
    if isinstance(data, dict) and "flush_interval_ms" in data:
        bus.set_flush_interval_ms(data["flush_interval_ms"])
    return JSONResponse(bus.config())


async def get_logs(_: Request) -> JSONResponse:
    return JSONResponse(
        {
            "entries": bus.snapshot(),
            "config": bus.config(),
            "stats": bus.stats(),
            "load": load_probe.snapshot(),
        }
    )


async def get_load(_: Request) -> JSONResponse:
    """Текущая очередь движков модели (опрос GET /get_load)."""
    return JSONResponse({"load": load_probe.snapshot()})


async def clear_logs(_: Request) -> JSONResponse:
    bus.clear()
    return JSONResponse({"status": "cleared", **bus.stats()})


async def ws_logger(websocket: WebSocket) -> None:
    await websocket.accept()
    queue = bus.subscribe()
    try:
        await websocket.send_json(
            {
                "type": "init",
                "entries": bus.snapshot(),
                "config": bus.config(),
                "stats": bus.stats(),
                "load": load_probe.snapshot(),
            }
        )
    except Exception:
        bus.unsubscribe(queue)
        return

    async def reader() -> None:
        while True:
            msg = await websocket.receive_json()
            if isinstance(msg, dict) and msg.get("type") == "set_config":
                if "flush_interval_ms" in msg:
                    bus.set_flush_interval_ms(msg["flush_interval_ms"])
                await websocket.send_json({"type": "config", "config": bus.config()})

    async def writer() -> None:
        while True:
            payload = await queue.get()
            await websocket.send_json(payload)

    reader_task = asyncio.create_task(reader())
    writer_task = asyncio.create_task(writer())
    try:
        await asyncio.wait({reader_task, writer_task}, return_when=asyncio.FIRST_COMPLETED)
    except WebSocketDisconnect:
        pass
    finally:
        for task in (reader_task, writer_task):
            task.cancel()
        bus.unsubscribe(queue)


# Register dashboard routes BEFORE the catch-all so they are matched first.
app.add_api_route(f"{DASH}/healthz", healthz, methods=["GET"], include_in_schema=False)
app.add_api_route(f"{DASH}/api/config", get_config, methods=["GET"], include_in_schema=False)
app.add_api_route(f"{DASH}/api/config", set_config, methods=["POST"], include_in_schema=False)
app.add_api_route(f"{DASH}/api/logs", get_logs, methods=["GET"], include_in_schema=False)
app.add_api_route(f"{DASH}/api/load", get_load, methods=["GET"], include_in_schema=False)
app.add_api_route(f"{DASH}/api/clear", clear_logs, methods=["POST"], include_in_schema=False)
app.add_api_websocket_route(f"{DASH}/ws", ws_logger)

# Built SPA assets (hashed JS/CSS). Mounted only when a build is present.
if ASSETS_DIR.is_dir():
    app.mount(f"{DASH}/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")

app.add_api_route(DASH, dashboard_redirect, methods=["GET"], include_in_schema=False)
app.add_api_route(f"{DASH}/", dashboard, methods=["GET"], include_in_schema=False)


# ─── Transparent proxy (catch-all) ────────────────────────────────────────────

_PROXY_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]


@app.api_route("/{path:path}", methods=_PROXY_METHODS, include_in_schema=False)
async def catch_all(request: Request, path: str) -> Any:  # noqa: ARG001
    return await proxy.forward(request)


@app.exception_handler(404)
async def not_found(_: Request, __: Any) -> PlainTextResponse:  # pragma: no cover
    return PlainTextResponse("not found", status_code=404)
