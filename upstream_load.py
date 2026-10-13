"""Очередь самого движка модели, а не прокси.

У sglang своя очередь под капотом: при ``--max-running-requests 10`` он сам
решает, что запустить, а что придержать — длинный контекст занимает слоты, и
остальные ждут. Эта очередь не совпадает с очередью прокси и по логам видна
только строками вида ``#running-req: 1 ... #queue-req: 5``.

Живые числа отдаёт ``GET /v1/loads``:

    {"loads": [{"dp_rank": 0, "num_running_reqs": 3, "num_waiting_reqs": 0,
                "num_used_tokens": 37248, "num_waiting_uncached_tokens": 0, ...}], ...}

Старый ``GET /get_load`` (список с ``num_reqs``/``num_tokens``/``num_pending_tokens``)
sglang объявил устаревшим; к нему откатываемся, только если ``/v1/loads`` нет (404).

Движки без обеих ручек (vLLM — у него нет ни ``/v1/loads``, ни ``/get_load``)
отдают те же числа в Prometheus ``GET /metrics`` — это последний фоллбэк, так в
строку очереди попадает и reranker на vLLM, а не только sglang.

Модуль опрашивает его и держит последний снимок, чтобы интерфейс показывал
загрузку постоянно, а не только когда идут запросы.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

import httpx

log = logging.getLogger("weblogger.load")

# Имена Prometheus-метрик для фоллбэка. Первое совпавшее имя из группы и даёт
# число — так один парсер покрывает и sglang, и vLLM.
_METRIC_RUNNING = ("sglang:num_running_reqs", "vllm:num_requests_running")
_METRIC_WAITING = ("sglang:num_queue_reqs", "vllm:num_requests_waiting")
_METRIC_TOKENS = ("sglang:num_used_tokens",)  # у vLLM абсолютного счётчика нет
_WANTED_METRICS = frozenset(_METRIC_RUNNING + _METRIC_WAITING + _METRIC_TOKENS)
_MODEL_LABEL_RE = re.compile(r'model_name="([^"]*)"')


def parse_targets(raw: str) -> list[tuple[str, str]]:
    """Разобрать настройку вида ``имя=url,имя2=url2``.

    Без ``имя=`` берётся сам адрес — так настройку можно задать одним URL.
    """
    out: list[tuple[str, str]] = []
    for chunk in (raw or "").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if "=" in chunk:
            name, url = chunk.split("=", 1)
        else:
            name, url = chunk, chunk
        url = url.strip().rstrip("/")
        if url:
            out.append((name.strip() or url, url))
    return out


def _summarize(payload: Any) -> dict[str, Any] | None:
    """Свести ответ /v1/loads (или старого /get_load) к одному набору чисел.

    При data-parallel движок отдаёт по записи на ранг — складываем: человеку
    важна общая загрузка, а не раскладка по рангам.
    """
    if isinstance(payload, dict):
        payload = payload.get("loads")
    if not isinstance(payload, list) or not payload:
        return None
    running = waiting = tokens = pending = 0
    ranks = 0
    for item in payload:
        if not isinstance(item, dict):
            continue
        ranks += 1
        running += int(item.get("num_running_reqs", item.get("num_reqs")) or 0)
        waiting += int(item.get("num_waiting_reqs") or 0)
        tokens += int(item.get("num_used_tokens", item.get("num_tokens")) or 0)
        pending += int(item.get("num_waiting_uncached_tokens", item.get("num_pending_tokens")) or 0)
    if not ranks:
        return None
    return {
        "running": running,
        "waiting": waiting,
        "tokens": tokens,
        "pending_tokens": pending,
        "ranks": ranks,
    }


def _parse_metrics(text: str) -> dict[str, Any] | None:
    """Свести Prometheus-экспозицию движка к running/waiting/tokens/model.

    Gauge движок дублирует по рангам TP/PP/EP с одинаковым значением, поэтому по
    каждому имени берём максимум, а не сумму. Возвращает None, если ни running,
    ни waiting не нашлись.
    """
    best: dict[str, float] = {}
    model: str | None = None
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        head, _, value = line.rpartition(" ")
        if not head:
            continue
        name = head.split("{", 1)[0].strip()
        if name not in _WANTED_METRICS:
            continue
        try:
            v = float(value)
        except ValueError:
            continue
        if name not in best or v > best[name]:
            best[name] = v
        if model is None:
            m = _MODEL_LABEL_RE.search(head)
            if m:
                model = m.group(1)

    def pick(names: tuple[str, ...]) -> float | None:
        vals = [best[n] for n in names if n in best]
        return max(vals) if vals else None

    running = pick(_METRIC_RUNNING)
    waiting = pick(_METRIC_WAITING)
    if running is None and waiting is None:
        return None
    tokens = pick(_METRIC_TOKENS)
    out: dict[str, Any] = {"running": int(running or 0), "waiting": int(waiting or 0)}
    if tokens is not None:
        out["tokens"] = int(tokens)
    if model:
        out["model"] = model
    return out


class LoadProbe:
    """Периодический опрос движков; последний снимок доступен всегда."""

    def __init__(self) -> None:
        self._targets: list[tuple[str, str]] = []
        self._interval = 2.0
        self._state: dict[str, dict[str, Any]] = {}
        self._task: asyncio.Task[None] | None = None
        self._on_update: Any = None
        # движки без /v1/loads (старый sglang) — опрашиваем по /get_load
        self._legacy: set[str] = set()

    def configure(self, targets: str, interval_seconds: float, on_update: Any = None) -> None:
        self._targets = parse_targets(targets)
        self._interval = max(0.5, float(interval_seconds))
        self._on_update = on_update

    async def _poll_one(self, client: httpx.AsyncClient, name: str, url: str) -> None:
        # 1) sglang /v1/loads (или устаревший /get_load).
        try:
            legacy = url in self._legacy
            r = await client.get(f"{url}{'/get_load' if legacy else '/v1/loads'}", timeout=4.0)
            if r.status_code == 404:
                # Переключаемся в обе стороны: пока движок перезапускается,
                # /v1/loads может кратко отдать 404, а в sglang 0.5.21 /get_load
                # удалён — «залипнуть» на старом пути значит потерять очередь.
                if legacy:
                    self._legacy.discard(url)
                    r = await client.get(f"{url}/v1/loads", timeout=4.0)
                else:
                    self._legacy.add(url)
                    r = await client.get(f"{url}/get_load", timeout=4.0)
            if r.status_code == 200:
                summary = _summarize(r.json())
                if summary is not None:
                    self._state[name] = {"name": name, "url": url, "ts": time.time(), **summary}
                    return
        except Exception:  # noqa: BLE001 — пробуем /metrics
            pass

        # 2) Prometheus /metrics — для движков без /v1/loads (vLLM и т.п.).
        try:
            r = await client.get(f"{url}/metrics", timeout=4.0)
            if r.status_code == 200:
                summary = _parse_metrics(r.text)
                if summary is not None:
                    self._state[name] = {"name": name, "url": url, "ts": time.time(), **summary}
                    return
            self._state[name] = {"name": name, "url": url, "error": f"HTTP {r.status_code}"}
        except Exception as exc:  # noqa: BLE001 — недоступный движок не повод падать
            self._state[name] = {"name": name, "url": url, "error": type(exc).__name__}

    async def _loop(self) -> None:
        async with httpx.AsyncClient() as client:
            while True:
                try:
                    await asyncio.gather(
                        *[self._poll_one(client, n, u) for n, u in self._targets]
                    )
                    if self._on_update is not None:
                        self._on_update(self.snapshot())
                    await asyncio.sleep(self._interval)
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001
                    log.exception("load: опрос сорвался")
                    await asyncio.sleep(self._interval)

    async def start(self) -> None:
        if not self._targets:
            return
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()
        self._task = None

    def snapshot(self) -> list[dict[str, Any]]:
        return [self._state[name] for name, _ in self._targets if name in self._state]


probe = LoadProbe()
