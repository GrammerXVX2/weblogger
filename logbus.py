"""In-memory log bus: ring buffer + throttled WebSocket fan-out.

A burst of upstream traffic can produce hundreds of records per second. To keep
the dashboard responsive (and avoid spamming the socket), records are appended
to a ring buffer and flushed to subscribers in batches no more often than
``flush_interval_ms`` — a value the dashboard can tune live.
"""
from __future__ import annotations

import asyncio
import itertools
import time
from collections import deque
from typing import Any, Deque

from config import settings


class LogBus:
    def __init__(self) -> None:
        self._buffer: Deque[dict[str, Any]] = deque(maxlen=max(50, settings.buffer_size))
        self._subscribers: set[asyncio.Queue[list[dict[str, Any]]]] = set()
        self._pending: list[dict[str, Any]] = []
        self._flush_interval_ms: int = self._clamp_interval(settings.flush_interval_ms)
        self._ids = itertools.count(1)
        self._task: asyncio.Task[None] | None = None
        self._running = False
        self._started_at = time.time()
        self._total = 0
        self._errors = 0

    # ─── lifecycle ────────────────────────────────────────────────────────────

    async def start(self) -> None:
        self._running = True
        self._started_at = time.time()
        if self._task is None:
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        self._running = False
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    # ─── config ────────────────────────────────────────────────────────────────

    @staticmethod
    def _clamp_interval(value: int) -> int:
        try:
            v = int(value)
        except (TypeError, ValueError):
            return 400
        return max(0, min(10_000, v))

    @property
    def flush_interval_ms(self) -> int:
        return self._flush_interval_ms

    def set_flush_interval_ms(self, value: int) -> int:
        self._flush_interval_ms = self._clamp_interval(value)
        return self._flush_interval_ms

    def config(self) -> dict[str, Any]:
        return {
            "flush_interval_ms": self._flush_interval_ms,
            "buffer_size": self._buffer.maxlen,
            "max_body_kb": settings.max_body_kb,
            "upstream": settings.upstream_base_url,
        }

    def stats(self) -> dict[str, Any]:
        return {
            "total": self._total,
            "errors": self._errors,
            "buffered": len(self._buffer),
            "subscribers": len(self._subscribers),
            "uptime_s": round(time.time() - self._started_at, 1),
            "flush_interval_ms": self._flush_interval_ms,
        }

    # ─── publish / subscribe ────────────────────────────────────────────────────

    def publish(self, entry: dict[str, Any]) -> None:
        """Записать завершённый запрос (одним куском)."""
        self.open_entry(entry)
        self.close_entry(entry, {})

    def open_entry(self, entry: dict[str, Any]) -> int:
        """Показать запрос сразу, как только он принят.

        Раньше запись появлялась только в момент завершения ответа: генерация
        идёт десятки секунд, и всё это время в логгере не было ничего —
        со стороны выглядело как «запрос отправлен, а его нет».

        Запись кладётся в буфер и в рассылку немедленно, с пометкой
        ``in_flight``; недостающие поля дополняются в close_entry.
        """
        entry["id"] = next(self._ids)
        entry["in_flight"] = True
        self._buffer.append(entry)
        self._pending.append(entry)
        self._total += 1
        return entry["id"]

    def close_entry(self, entry: dict[str, Any], patch: dict[str, Any]) -> None:
        """Дополнить запись результатом и разослать её повторно.

        В буфере лежит тот же объект, поэтому правка на месте обновляет и
        снимок для новых подписчиков. Подписчикам запись уходит второй раз с
        тем же id — интерфейс заменяет её по id.
        """
        entry.update(patch)
        entry["in_flight"] = False
        self._pending.append(entry)
        status = entry.get("status")
        if isinstance(status, int) and status >= 400:
            self._errors += 1

    def broadcast(self, payload: dict[str, Any]) -> None:
        """Разослать служебное сообщение подписчикам, минуя буфер записей.

        Нужно для того, что не является запросом — например, загрузки движка:
        её надо показывать постоянно, в том числе когда трафика нет и обычная
        рассылка молчит.
        """
        dead: list[asyncio.Queue[list[dict[str, Any]]]] = []
        for q in self._subscribers:
            try:
                q.put_nowait(payload)  # type: ignore[arg-type]
            except asyncio.QueueFull:
                dead.append(q)
        for q in dead:
            self._subscribers.discard(q)

    def subscribe(self) -> asyncio.Queue[list[dict[str, Any]]]:
        q: asyncio.Queue[list[dict[str, Any]]] = asyncio.Queue(maxsize=256)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[list[dict[str, Any]]]) -> None:
        self._subscribers.discard(q)

    def snapshot(self) -> list[dict[str, Any]]:
        return list(self._buffer)

    def snapshot_slice(
        self, limit: int, before_id: int | None = None
    ) -> tuple[list[dict[str, Any]], bool, int | None]:
        """Хвост буфера постранично: (записи, есть ли ещё, старейший выданный id).

        Записи идут от старых к новым, как в snapshot(). Страница — это первые
        ``limit`` записей с ``id < before_id``, считая от конца очереди (без
        before_id — просто последние): id растут монотонно, поэтому достаточно
        одного прохода с хвоста, без сортировки.
        """
        limit = max(0, int(limit))
        picked: list[dict[str, Any]] = []
        has_more = False
        if limit > 0:
            for entry in reversed(self._buffer):
                if before_id is not None and entry.get("id", 0) >= before_id:
                    continue
                if len(picked) >= limit:
                    # Полная страница набрана и за ней есть ещё: курсор
                    # (старейший выданный id) страницу листает дальше.
                    has_more = True
                    break
                picked.append(entry)
        picked.reverse()
        oldest_id = picked[0]["id"] if picked else None
        return picked, has_more, oldest_id

    def find_entry(self, entry_id: int) -> dict[str, Any] | None:
        """Запись с точным id — целиком, с телами: лента едет компактной, а
        тела деталей подгружаются по одному запросу на запись."""
        for entry in reversed(self._buffer):
            if entry.get("id") == entry_id:
                return entry
        return None

    def last_seen_by_model(self, scan: int = 200) -> dict[str, float]:
        """Модель → время последнего запроса среди ``scan`` свежих записей."""
        out: dict[str, float] = {}
        for entry in reversed(list(self._buffer)[-scan:]):
            model = entry.get("model")
            if not isinstance(model, str) or not model or model in out:
                continue
            ts = entry.get("ts")
            if isinstance(ts, (int, float)):
                out[model] = float(ts)
        return out

    def clear(self) -> None:
        self._buffer.clear()
        self._pending.clear()
        self._total = 0
        self._errors = 0

    # ─── broadcast loop ──────────────────────────────────────────────────────────

    async def _run(self) -> None:
        while self._running:
            # Honor the live-configurable interval; never busy-loop below ~30ms.
            await asyncio.sleep(max(0.03, self._flush_interval_ms / 1000))
            if not self._pending:
                continue
            batch = self._pending
            self._pending = []
            stats = self.stats()
            dead: list[asyncio.Queue[list[dict[str, Any]]]] = []
            for q in self._subscribers:
                payload = {"type": "batch", "entries": batch, "stats": stats}
                try:
                    q.put_nowait(payload)  # type: ignore[arg-type]
                except asyncio.QueueFull:
                    # Slow consumer — drop its oldest pending payload, keep newest.
                    try:
                        q.get_nowait()
                        q.put_nowait(payload)  # type: ignore[arg-type]
                    except (asyncio.QueueEmpty, asyncio.QueueFull):
                        dead.append(q)
            for q in dead:
                self._subscribers.discard(q)


bus = LogBus()
