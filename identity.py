"""Кто прислал запрос: сопоставление API-ключа с человеком и привязка к адресу.

Ключи заведены в lite-proxy, и там же записано, кому какой выдан (поле
``note``). Weblogger стоит перед ним и видит заголовок с ключом, поэтому может
показать имя вместо безликого адреса.

Две отдельные задачи:

1. **Ключ → имя.** Считаем ``key_id`` тем же способом, что и lite-proxy —
   первые 12 символов sha256 ключа, — и берём имя из его админского списка.
   Сам ключ никуда не сохраняется и в записи лога не попадает.

2. **Адрес → имя.** Часть запросов приходит без ключа. Если с этого же адреса
   уже был запрос с ключом, разумно приписать их тому же человеку. Приватные
   адреса из такой привязки исключены: на одной машине живёт несколько
   сервисов, и они делят адрес — привязка приписала бы чужие запросы.
"""
from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import logging
import time
from pathlib import Path
from typing import Any

import httpx

log = logging.getLogger("weblogger.identity")


def key_id_of(raw_key: str) -> str:
    """key_id ключа — как его считает lite-proxy (sha256 hex, первые 12)."""
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:12]


def extract_key(headers: Any) -> str | None:
    """Достать сырой ключ из заголовков (x-api-key либо Bearer)."""
    if headers is None:
        return None
    key = headers.get("x-api-key")
    if key and key.strip():
        return key.strip()
    auth = headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        return token or None
    return None


def is_shared_address(ip: str) -> bool:
    """Адрес, по которому заведомо нельзя опознавать человека.

    Только петлевые, link-local и unspecified: там всегда несколько
    процессов на одной машине.

    Отсекать по «приватности» нельзя: корпоративная сеть целиком приватная
    (10.77.x.x), и такое правило запретило бы привязку для всех живых
    клиентов. Машины, где рядом крутится несколько сервисов, ловятся не
    диапазоном, а по факту — см. `_ambiguous` в реестре.
    """
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return True
    return addr.is_loopback or addr.is_link_local or addr.is_unspecified or addr.is_multicast


class IdentityRegistry:
    """Справочник «ключ → человек» плюс выученные привязки адресов."""

    def __init__(
        self,
        admin_url: str = "",
        admin_token: str = "",
        overrides_file: str = "",
        refresh_seconds: int = 300,
    ) -> None:
        self._admin_url = admin_url.rstrip("/")
        self._admin_token = admin_token
        self._overrides_file = overrides_file
        self._refresh_seconds = max(30, refresh_seconds)
        # key_id → {"name", "product"}
        self._by_key: dict[str, dict[str, str]] = {}
        # ip → key_id, выучено из запросов с ключом
        self._by_ip: dict[str, str] = {}
        # Адреса, с которых приходили РАЗНЫЕ ключи. Это и есть та самая машина
        # с несколькими сервисами: привязывать её к человеку нельзя, иначе
        # чужие запросы запишутся на того, кто просто пришёл первым.
        self._ambiguous: set[str] = set()
        self._loaded_at = 0.0
        self._task: asyncio.Task[None] | None = None

    def configure(
        self,
        admin_url: str,
        admin_token: str,
        overrides_file: str,
        refresh_seconds: int,
    ) -> None:
        """Задать источники имён до старта (вызывается из proxy.startup)."""
        self._admin_url = (admin_url or "").rstrip("/")
        self._admin_token = admin_token or ""
        self._overrides_file = overrides_file or ""
        self._refresh_seconds = max(30, refresh_seconds)

    # ── источники имён ───────────────────────────────────────────────────────

    def _load_overrides(self) -> None:
        """Ручной справочник: {"<key_id>": "Имя"} либо {"<key_id>": {...}}.

        Нужен, когда админский список недоступен или имя надо переопределить.
        """
        if not self._overrides_file:
            return
        path = Path(self._overrides_file)
        if not path.exists():
            return
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            log.warning("identities: не прочитал %s: %s", path, exc)
            return
        if not isinstance(data, dict):
            return
        for kid, val in data.items():
            if isinstance(val, str):
                self._by_key[str(kid)] = {"name": val, "product": ""}
            elif isinstance(val, dict):
                self._by_key[str(kid)] = {
                    "name": str(val.get("name") or val.get("note") or ""),
                    "product": str(val.get("product") or ""),
                    "private": bool(val.get("private") or val.get("private_log")),
                }

    async def refresh(self) -> int:
        """Перечитать список ключей из админского API lite-proxy.

        Выходные данные:
        - Сколько имён известно после обновления.
        """
        if self._admin_url and self._admin_token:
            url = f"{self._admin_url}/admin/api/keys"
            try:
                async with httpx.AsyncClient(timeout=10.0) as c:
                    r = await c.get(url, headers={"X-Admin-Token": self._admin_token})
                if r.status_code == 200:
                    payload = r.json()
                    keys = payload.get("keys") if isinstance(payload, dict) else payload
                    if isinstance(keys, list):
                        for k in keys:
                            if not isinstance(k, dict):
                                continue
                            kid = str(k.get("key_id") or "")
                            if not kid:
                                continue
                            self._by_key[kid] = {
                                "name": str(k.get("note") or ""),
                                "product": str(k.get("product") or ""),
                                # Приватный лог: содержимое запросов и ответов
                                # этого ключа не сохраняется.
                                "private": bool(k.get("private_log")),
                            }
                else:
                    log.warning("identities: админский список вернул %s", r.status_code)
            except Exception as exc:  # noqa: BLE001 — источник имён не критичен
                log.warning("identities: не забрал список ключей: %s", exc)

        # Ручной справочник поверх: он важнее автоматического.
        self._load_overrides()
        self._loaded_at = time.time()
        return len(self._by_key)

    async def _loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(self._refresh_seconds)
                await self.refresh()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("identities: обновление сорвалось")

    async def start(self) -> None:
        await self.refresh()
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()
        self._task = None

    # ── опознание ────────────────────────────────────────────────────────────

    def resolve(self, headers: Any, ip: str) -> dict[str, Any]:
        """Определить, от кого запрос.

        Параметры:
        - headers: заголовки запроса (ищется ключ).
        - ip: адрес клиента.

        Что делает:
        - По ключу находит имя и попутно запоминает связку «адрес → ключ»,
          если адрес не общий.
        - Без ключа пробует выученную связку.

        Выходные данные:
        - {"key_id", "user_name", "user_product", "identity_source"};
          identity_source — "key" | "ip" | "" (не опознан).
        """
        out: dict[str, Any] = {}
        raw = extract_key(headers)
        if raw:
            kid = key_id_of(raw)
            out["key_id"] = kid
            known = self._by_key.get(kid)
            if known:
                out["user_name"] = known.get("name") or ""
                out["user_product"] = known.get("product") or ""
                out["private"] = bool(known.get("private"))
            out["identity_source"] = "key"
            if ip and not is_shared_address(ip):
                seen = self._by_ip.get(ip)
                if seen is not None and seen != kid:
                    # С этого адреса ходят под разными ключами — машина общая.
                    self._ambiguous.add(ip)
                    self._by_ip.pop(ip, None)
                elif ip not in self._ambiguous:
                    self._by_ip[ip] = kid
            return out

        kid = self._by_ip.get(ip) if ip and ip not in self._ambiguous else None
        if kid:
            out["key_id"] = kid
            known = self._by_key.get(kid)
            if known:
                out["user_name"] = known.get("name") or ""
                out["user_product"] = known.get("product") or ""
                out["private"] = bool(known.get("private"))
            out["identity_source"] = "ip"
        return out

    def stats(self) -> dict[str, Any]:
        return {
            "known_keys": len(self._by_key),
            "learned_ips": len(self._by_ip),
            "loaded_at": self._loaded_at,
        }


registry = IdentityRegistry()
