"""Transparent reverse proxy with capture.

Forwards an incoming request to the configured upstream verbatim, streams the
response back to the caller without buffering (so token streaming stays live),
and — in parallel — tees a capped copy of the request/response into a log
record that is published to the bus.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from capture import StreamAccumulator, TurnTracker, parse_request
from config import settings
from identity import registry
from logbus import bus
from media import NOT_JSON, extract_media, store as media_store
from metrics import extract_metrics

# Тело крупнее этого разбирается в потоке: декодирование мегабайтов base64
# не должно замирать весь цикл событий, пока идут чужие стримы.
_THREAD_PARSE_BYTES = 256 * 1024

# Номера ходов живут между запросами: цикл инструментов одного хода приходит
# несколькими запросами подряд и должен получить общий ключ.
_turns = TurnTracker()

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
    if settings.capture_media:
        media_store.configure(
            settings.media_dir,
            max_item_bytes=settings.media_max_item_mb << 20,
            max_total_bytes=settings.media_max_total_mb << 20,
        )
    registry.configure(
        admin_url=settings.identity_admin_url,
        admin_token=settings.identity_admin_token,
        overrides_file=settings.identity_overrides_file,
        refresh_seconds=settings.identity_refresh_seconds,
    )
    await registry.start()


async def shutdown() -> None:
    global _client
    await registry.stop()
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


def _bump_turn_count(record: dict[str, Any]) -> None:
    """Дописать записи размер её хода на момент закрытия.

    turn_count растёт по мере хода — интерфейсу этого достаточно: записи в
    logbus изменяемы по id, и подписчики получают обновление каждой записи.
    """
    key = record.get("turn_key")
    if not key:
        return
    record["turn_count"] = max(int(record.get("turn_seq") or 0) + 1, _turns.count(key))


async def forward(request: Request) -> Any:
    cap = settings.max_body_bytes
    # Запрос режется отдельным лимитом: у агентов тело доходит до сотен
    # килобайт, и общая для ответа граница прятала именно то, ради чего
    # в лог и смотрят.
    req_cap = settings.max_request_body_bytes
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
        "request_truncated": len(req_body) > req_cap,
    }
    # Кто прислал: имя владельца ключа, либо выученная привязка адреса.
    who = registry.resolve(request.headers, effective_ip)
    base_entry.update(who)
    # Приватный лог: содержимое не сохраняется вовсе — ни тела, ни реплики,
    # ни собранного ответа. Остаются имя, модель, токены, длительность,
    # статус и размеры: статистика и лимиты не страдают, а прочитать, о чём
    # человек спрашивал, нельзя даже с доступом к серверу.
    private = bool(who.get("private"))
    # Вложения выносятся из тела до показа: иначе base64 на мегабайты упирается
    # в лимит захвата и едет в каждый кадр WebSocket. У приватного ключа не
    # сохраняется ничего — вложения тоже.
    extracted = None
    if settings.capture_media and not private and req_body:
        ctype = request.headers.get("content-type", "")
        if len(req_body) > _THREAD_PARSE_BYTES:
            extracted = await asyncio.to_thread(extract_media, req_body, ctype)
        else:
            extracted = extract_media(req_body, ctype)
    if settings.capture_request_body and not private:
        if extracted is not None and extracted.display is not None:
            base_entry["request_body"] = extracted.display[:req_cap]
            base_entry["request_truncated"] = len(extracted.display) > req_cap
        else:
            base_entry["request_body"] = _decode(req_body[:req_cap], "")
    if extracted is not None and extracted.items:
        base_entry["media"] = extracted.items
    # Модель берём из тела в памяти, а не из сохранённого куска: у приватного
    # ключа сохранённого нет, но имя модели не секрет и нужно для статистики.
    base_entry["model"] = _peek_model(_decode(req_body[:4096], ""))
    # Разбираем ПОЛНОЕ тело, а не обрезанное для показа: у ZCode запрос
    # доходит до 166 КБ, и реплика человека вместе с metadata.session_id
    # оказывается за границей 64 КБ — из сохранённого куска их не достать.
    if extracted is not None and extracted.body is not NOT_JSON:
        info = parse_request(req_body, request.headers, body=extracted.body)
    else:
        info = parse_request(req_body, request.headers)
    # Реплика человека — это и есть то, что прячем; счётчики и признак шага
    # цикла не раскрывают содержания, поэтому остаются: без них лента
    # превратилась бы в набор безликих строк.
    fields = (
        "session_id", "turn_id", "is_tool_step", "synthetic",
        "messages_count", "tools_count", "tool_results_count", "system_chars",
    )
    if not private:
        fields = ("user_prompt", *fields)
    for field in fields:
        if field in info:
            base_entry[field] = info[field]
    # Привязка хода учитывает, от кого пришёл запрос: сабагент наследует ход
    # последней реплики того же клиента, поэтому клиент нужен и здесь.
    info["client_ip"] = effective_ip
    if isinstance(who, dict) and who.get("key_id"):
        info["key_id"] = who["key_id"]
    turn_key, turn_started = _turns.assign(info, effective_ip)
    base_entry["turn_key"] = turn_key
    base_entry["turn_started"] = turn_started
    base_entry["turn_seq"] = _turns.next_seq(turn_key)
    # turn_count дорастает в close_entry до общего числа запросов в ходе.

    # Показываем запрос сразу: генерация идёт десятки секунд, и всё это время
    # его не было видно в логгере вовсе.
    record = base_entry
    bus.open_entry(record)

    start = time.perf_counter()
    try:
        upstream_req = get_client().build_request(method, target, headers=fwd_headers, content=req_body)
        upstream = await get_client().send(upstream_req, stream=True)
    except httpx.RequestError as exc:
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        detail = str(exc) or exc.__class__.__name__
        bus.close_entry(
            record,
            {
                "status": 502,
                "duration_ms": duration_ms,
                "response_content_type": "application/json",
                "response_bytes": 0,
                "response_truncated": False,
                "response_body": "",
                "metrics": {},
                "error": f"upstream connection error: {detail}",
            },
        )
        return JSONResponse(
            status_code=502,
            content={"error": "bad_gateway", "detail": f"upstream unreachable: {detail}"},
        )
    finally:
        _bump_turn_count(record)

    ttfb_ms = round((time.perf_counter() - start) * 1000, 1)
    content_encoding = upstream.headers.get("content-encoding", "")
    response_ct = upstream.headers.get("content-type", "")
    captured = bytearray()
    is_stream = "ndjson" in response_ct.lower() or "event-stream" in response_ct.lower()
    # Поток разбирается на лету: токены приходят последним событием, а показ
    # обрезан на max_body_kb — из усечённого буфера метрики не достать вовсе.
    acc = StreamAccumulator() if is_stream else None
    total_bytes = 0

    async def streamer():
        nonlocal total_bytes
        try:
            async for chunk in upstream.aiter_raw():
                total_bytes += len(chunk)
                if acc is not None:
                    acc.feed(chunk)
                if len(captured) < cap:
                    captured.extend(chunk[: cap - len(captured)])
                yield chunk
        finally:
            await upstream.aclose()
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            body_text = (
                _decode(bytes(captured), content_encoding) if settings.capture_response_body else ""
            )
            if acc is not None:
                acc.close()
                metrics = acc.metrics(duration_ms)
            else:
                metrics = extract_metrics(response_ct, body_text)
            if private:
                # Собранный текст ответа пересказывает вопрос — убираем его
                # вместе с телом. Числа (токены, события, скорость) остаются.
                metrics.pop("assembled_text", None)
                body_text = ""
            patch: dict[str, Any] = {
                "status": upstream.status_code,
                "duration_ms": duration_ms,
                "ttfb_ms": ttfb_ms,
                "response_content_type": response_ct,
                # Показываем реальный объём ответа, а не размер сохранённого
                # куска: у длинного стрима это разные числа на порядок.
                "response_bytes": total_bytes or len(captured),
                "response_truncated": total_bytes > len(captured),
                "metrics": metrics,
                "stream": is_stream,
            }
            if settings.capture_response_body and not private:
                patch["response_body"] = body_text
            if upstream.status_code >= 400 and not private:
                patch["error"] = body_text[:2000]
            if private:
                patch["private"] = True
            # Prefer the model echoed in the response, if any.
            patch["model"] = _peek_model(body_text) or record.get("model")

            bus.close_entry(record, patch)
            _bump_turn_count(record)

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
