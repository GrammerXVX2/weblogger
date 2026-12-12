"""Пагинация ленты, выдача одной записи и живой список моделей.

Запуск: python -m pytest test_pagination.py -x -q
       либо python test_pagination.py (обычные assert'ы, без pytest).
"""
from __future__ import annotations

import contextlib
import json
import time

import httpx
from fastapi.testclient import TestClient

import app as appmod
import proxy
from config import settings
from logbus import bus

DASH = settings.dashboard_path

failures = 0


def check(name: str, cond: bool, detail: object = "") -> None:
    global failures
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else f"  → {detail}"))
    if not cond:
        failures += 1


# ─── Фикстуры руками: без pytest-зависимостей ───────────────────────────────


@contextlib.contextmanager
def client():
    with TestClient(appmod.app) as c:
        yield c


class _Monkey:
    """Минимальный monkeypatch: setattr с восстановлением на выходе."""

    def __init__(self) -> None:
        self._undo: list[tuple[object, str, object, bool]] = []

    def setattr(self, obj: object, name: str, value: object) -> None:
        had = hasattr(obj, name)
        self._undo.append((obj, name, getattr(obj, name) if had else None, had))
        setattr(obj, name, value)

    def undo(self) -> None:
        for obj, name, old, had in reversed(self._undo):
            if had:
                setattr(obj, name, old)
            else:
                try:
                    delattr(obj, name)
                except AttributeError:
                    pass
        self._undo.clear()


@contextlib.contextmanager
def monkeypatch():
    m = _Monkey()
    try:
        yield m
    finally:
        m.undo()


# ─── Данные ──────────────────────────────────────────────────────────────────


def fake_entry(i: int, big: bool = False) -> dict:
    return {
        "ts": 1_700_000_000.0 + i,
        "client_ip": "127.0.0.1",
        "client_port": 50000 + i,
        "method": "POST",
        "path": "/v1/chat/completions",
        "model": "test-model" if i % 3 == 0 else "other-model",
        "status": 500 if i % 7 == 0 else 200,
        "request_bytes": 3000 + i,
        "response_bytes": (200_000 if big else 1000) + i,
        "response_truncated": big,
        "duration_ms": 10.0 + i,
        "metrics": {"prompt_tokens": i, "eval_tokens": i * 2},
        "request_body": json.dumps({"n": i, "pad": "q" * 100}),
        "response_body": "resp-" + str(i),
    }


def seed(n: int = 120, big_every: int = 10) -> list[int]:
    """Очистить шину и наполнить n записями; вернуть присвоенные id по возрастанию."""
    bus.clear()
    ids = []
    for i in range(1, n + 1):
        entry = fake_entry(i, big=(i % big_every == 0))
        bus.publish(entry)
        ids.append(entry["id"])
    return ids


def reset_models_cache() -> None:
    appmod._models_cache.update(ts=0.0, data=[], error=None)


class FakeResponse:
    def __init__(self, payload: dict) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        pass

    def json(self) -> dict:
        return self._payload


class FakeUpstream:
    """Подменяет proxy.get_client(): либо отдаёт /v1/models, либо падает."""

    def __init__(self, payload: dict | None = None, exc: Exception | None = None) -> None:
        self.payload = payload
        self.exc = exc
        self.urls: list[str] = []

    async def get(self, url: str) -> FakeResponse:
        self.urls.append(url)
        if self.exc is not None:
            raise self.exc
        return FakeResponse(self.payload)


MODELS_PAYLOAD = {
    "data": [
        {"id": "test-model", "object": "model"},
        {"id": "other-model", "object": "model"},
        {"id": "never-seen-model", "object": "model"},
        "not-a-dict-should-be-skipped",
    ]
}


# ─── Тесты: /api/logs ────────────────────────────────────────────────────────


def test_default_limit_is_50():
    seed(120)
    with client() as c:
        r = c.get(f"{DASH}/api/logs", params={"compact": "false"})
        assert r.status_code == 200
        body = r.json()
        check("default limit=50 (compact=false, без limit)", len(body["entries"]) == 50, len(body["entries"]))
        check("форма ответа: config/stats/load/cursor",
              all(k in body for k in ("entries", "config", "stats", "load", "cursor")), list(body))
        # Запрос вовсе без параметров при тяжёлом буфере → компактная страница.
        r2 = c.get(f"{DASH}/api/logs")
        body2 = r2.json()
        check("no-params, буфер > 2 МБ: тихо компактно и 50",
              len(body2["entries"]) == 50 and all("request_body" not in e for e in body2["entries"]),
              (len(body2["entries"]), "request_body" in (body2["entries"][0] if body2["entries"] else {})))
        check("no-params: has_more True", body2["cursor"]["has_more"] is True, body2["cursor"])


def test_no_params_small_buffer_full_snapshot():
    bus.clear()
    for i in range(2):
        bus.publish(fake_entry(i + 1))
    with client() as c:
        r = c.get(f"{DASH}/api/logs")
        body = r.json()
        check("лёгкий буфер, без параметров: старый полный снимок",
              len(body["entries"]) == 2
              and all("request_body" in e and "response_body" in e for e in body["entries"])
              and body["cursor"] == {"oldest_id": body["entries"][0]["id"], "has_more": False},
              body["cursor"])


def test_limit_10():
    seed(120)
    with client() as c:
        r = c.get(f"{DASH}/api/logs", params={"limit": 10, "compact": "false"})
        body = r.json()
        check("limit=10 отдаёт 10", len(body["entries"]) == 10, len(body["entries"]))
        ids = [e["id"] for e in body["entries"]]
        check("страница — свежие 10, по возрастанию id", ids == sorted(ids), ids)


def test_before_id_pages_backward():
    ids = seed(120)
    with client() as c:
        collected: list[int] = []
        before = None
        pages = 0
        while True:
            params = {"limit": 10}
            if before is not None:
                params["before_id"] = before
            body = c.get(f"{DASH}/api/logs", params=params).json()
            page_ids = [e["id"] for e in body["entries"]]
            check(f"страница {pages}: 10 записей", len(page_ids) == 10, len(page_ids))
            check(f"страница {pages}: id по возрастанию", page_ids == sorted(page_ids), page_ids)
            if collected:
                check(f"страница {pages}: строго старше предыдущей", page_ids[-1] < collected[0],
                      (page_ids[-1], collected[0]))
            collected = page_ids + collected
            pages += 1
            if not body["cursor"]["has_more"]:
                check(f"последняя страница ({pages}) — пустой дальнейший хвост",
                      body["cursor"]["oldest_id"] == collected[0], body["cursor"])
                break
            check("oldest_id — самая старая запись страницы",
                  before is None or body["cursor"]["oldest_id"] < before, body["cursor"])
            before = body["cursor"]["oldest_id"]
            assert pages < 20  # защита от вечного цикла
        check("обошли все 120 записей за 12 страниц", collected == ids and pages == 12,
              (len(collected), pages))


def test_compact_strips_bodies_keeps_sizes():
    seed(120)
    with client() as c:
        body = c.get(f"{DASH}/api/logs", params={"limit": 500, "compact": "true"}).json()
        check("compact: все 120 влезают в лимит 500", len(body["entries"]) == 120, len(body["entries"]))
        check("compact: тел нет",
              all("request_body" not in e and "response_body" not in e for e in body["entries"]),
              next((e for e in body["entries"] if "request_body" in e), None))
        sample = body["entries"][-1]
        check("compact: размеры и флаги остаются",
              all(k in sample for k in ("request_bytes", "response_bytes", "response_truncated", "metrics")),
              {k: sample.get(k) for k in ("request_bytes", "response_bytes", "response_truncated")})
        full = c.get(f"{DASH}/api/logs", params={"limit": 5, "compact": "false"}).json()
        check("compact=false: тела на месте",
              all("request_body" in e and "response_body" in e for e in full["entries"]),
              full["entries"][0].keys() if full["entries"] else None)
        check("compact=false всё равно respects limit", len(full["entries"]) == 5, len(full["entries"]))


def test_limit_clamped_to_500():
    seed(120)
    with client() as c:
        body = c.get(f"{DASH}/api/logs", params={"limit": 99999}).json()
        check("limit зажимается до 500 (и меньше буфера)", len(body["entries"]) == 120, len(body["entries"]))


def test_single_entry_endpoint():
    ids = seed(120)
    mid = ids[60]
    with client() as c:
        r = c.get(f"{DASH}/api/entries/{mid}")
        assert r.status_code == 200
        entry = r.json()
        check("одна запись: тот же id", entry["id"] == mid, entry.get("id"))
        check("одна запись: тела на месте",
              entry["request_body"] == json.dumps({"n": 61, "pad": "q" * 100}) and entry["response_body"] == "resp-61",
              (entry.get("request_body"), entry.get("response_body")))
        r404 = c.get(f"{DASH}/api/entries/999999")
        check("чужой id → 404", r404.status_code == 404, r404.status_code)
        rbad = c.get(f"{DASH}/api/entries/abc")
        check("нечисловой id → 404", rbad.status_code == 404, rbad.status_code)


def test_ws_init_compact_last_50():
    seed(120)
    with client() as c, c.websocket_connect(f"{DASH}/ws") as ws:
        msg = ws.receive_json()
        check("ws init: тип init", msg.get("type") == "init", msg.get("type"))
        check("ws init: 50 компактных записей",
              len(msg["entries"]) == 50
              and all("request_body" not in e and "response_body" not in e for e in msg["entries"]),
              len(msg["entries"]))
        check("ws init: has_more true и курсор",
              msg.get("has_more") is True and msg["cursor"]["has_more"] is True, msg.get("cursor"))
        check("ws init: config/stats/load на месте",
              all(k in msg for k in ("config", "stats", "load")), list(msg))


# ─── Тесты: /api/models ──────────────────────────────────────────────────────


def test_models_cached_shape_when_upstream_unreachable():
    seed(120)
    dead = FakeUpstream(exc=httpx.ConnectError("connection refused"))
    with monkeypatch() as m:
        m.setattr(proxy, "get_client", lambda: dead)
        reset_models_cache()
        with client() as c:
            r = c.get(f"{DASH}/api/models")
            assert r.status_code == 200
            body = r.json()
            check("upstream недоступен: форма с data/error/stale/fetched_at",
                  body["data"] == [] and body["stale"] is True and body["error"]
                  and isinstance(body["fetched_at"], float), body)
            check("upstream дёргался по {upstream}/v1/models",
                  dead.urls == [f"{settings.upstream_base_url}/v1/models"], dead.urls)

            # Кэш подогрет успешным ответом...
            good = FakeUpstream(payload=MODELS_PAYLOAD)
            m.setattr(proxy, "get_client", lambda: good)
            reset_models_cache()
            r2 = c.get(f"{DASH}/api/models")
            body2 = r2.json()
            ids = [item["id"] for item in body2["data"]]
            check("успех: список моделей с live=true",
                  body2["stale"] is False and body2["error"] is None
                  and ids == ["test-model", "other-model", "never-seen-model"]
                  and all(item.get("live") is True for item in body2["data"]), body2)
            seen = {item["id"]: item for item in body2["data"] if "last_seen_ts" in item}
            check("last_seen_ts у моделей из буфера, только у них",
                  set(seen) == {"test-model", "other-model"}
                  and seen["test-model"]["last_seen_ts"] == 1_700_000_000.0 + 120
                  - (120 % 3),  # последний i%3==0 → 120
                  seen)
            # ...и после сбоя остаётся последнее известное.
            m.setattr(proxy, "get_client", lambda: FakeUpstream(exc=httpx.ConnectError("refused")))
            appmod._models_cache["ts"] = 0.0  # форсируем обновление
            body3 = c.get(f"{DASH}/api/models").json()
            check("сбой с тёплым кэшем: stale, данные прежние",
                  body3["stale"] is True and body3["error"] and [i["id"] for i in body3["data"]] == ids,
                  (body3.get("stale"), body3.get("error")))


def test_models_served_from_cache_within_ttl():
    seed(120)
    good = FakeUpstream(payload=MODELS_PAYLOAD)
    with monkeypatch() as m:
        m.setattr(proxy, "get_client", lambda: good)
        reset_models_cache()
        with client() as c:
            c.get(f"{DASH}/api/models")
            c.get(f"{DASH}/api/models")
            check("в пределах TTL ходит в upstream один раз", len(good.urls) == 1, good.urls)


# ─── Тесты: snapshot_slice напрямую ──────────────────────────────────────────


def test_snapshot_slice_edges():
    ids = seed(5)
    got, more, oldest = bus.snapshot_slice(0)
    check("limit=0 → пусто", got == [] and more is False and oldest is None, (got, more, oldest))
    got, more, oldest = bus.snapshot_slice(10, before_id=ids[0])
    check("before_id ниже всех id → пусто", got == [] and more is False and oldest is None, (got, more, oldest))
    got, more, oldest = bus.snapshot_slice(2, before_id=10**9)
    check("большой before_id = обычный хвост", [e["id"] for e in got] == ids[-2:] and more is True
          and oldest == ids[-2], ([e["id"] for e in got], more, oldest))
    bus.clear()
    got, more, oldest = bus.snapshot_slice(10)
    check("пустой буфер → пусто", got == [] and more is False and oldest is None, (got, more, oldest))


# ─── Запуск без pytest ───────────────────────────────────────────────────────

ALL_TESTS = [
    test_default_limit_is_50,
    test_no_params_small_buffer_full_snapshot,
    test_limit_10,
    test_before_id_pages_backward,
    test_compact_strips_bodies_keeps_sizes,
    test_limit_clamped_to_500,
    test_single_entry_endpoint,
    test_ws_init_compact_last_50,
    test_models_cached_shape_when_upstream_unreachable,
    test_models_served_from_cache_within_ttl,
    test_snapshot_slice_edges,
]

if __name__ == "__main__":
    t0 = time.time()
    for fn in ALL_TESTS:
        print(fn.__name__)
        try:
            fn()
        except AssertionError as exc:
            check(f"{fn.__name__} не упал с assert", False, exc)
    print()
    print(f"ИТОГ за {time.time() - t0:.1f}с:", "всё прошло" if failures == 0 else f"провалов: {failures}")
    raise SystemExit(1 if failures else 0)
