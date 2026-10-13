"""Runtime configuration for the WebLogger microservice.

WebLogger is a transparent reverse proxy that sits in front of the liteProxy
(LiteLLM-style) upstream. It forwards every request unchanged, captures the
client address, request body, model response and metrics, and streams them to
a live dashboard.
"""
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ─── Upstream ────────────────────────────────────────────────────────────
    # Where the liteProxy (or any HTTP API) actually lives. Every request that
    # is not part of the dashboard is forwarded here verbatim.
    upstream_base_url: str = Field(default="http://host.docker.internal:11434")

    # Timeout for a single upstream request, in seconds. Long generations need
    # a generous value — streaming responses are not bounded by this per-chunk.
    upstream_timeout_seconds: float = Field(default=600.0)
    upstream_connect_timeout_seconds: float = Field(default=10.0)
    upstream_max_connections: int = Field(default=200)
    upstream_max_keepalive_connections: int = Field(default=50)

    # ─── Dashboard ───────────────────────────────────────────────────────────
    # URL prefix under which the dashboard, WebSocket and control API are
    # served. Everything NOT under this prefix is proxied upstream.
    dashboard_path: str = Field(default="/logger")

    # ─── Capture / ring buffer ────────────────────────────────────────────────
    # How many recent requests are retained in the in-memory ring buffer and
    # replayed to a dashboard client on connect.
    buffer_size: int = Field(default=500)

    # Minimum delay (ms) between live pushes to dashboard clients. Acts as an
    # anti-spam throttle: bursts of traffic are batched and flushed at most this
    # often. Adjustable live from the dashboard. 0 ≈ near real-time (~30ms tick).
    flush_interval_ms: int = Field(default=400)

    # Max bytes of request/response body captured per record (the rest is
    # truncated for display — the bytes forwarded to the client are untouched).
    max_body_kb: int = Field(default=64)


    # ─── Опознание клиентов ───────────────────────────────────────────────────
    # Админский API lite-proxy, откуда берутся имена владельцев ключей
    # (поле note). Пусто — имена не подтягиваются.
    identity_admin_url: str = Field(default="")
    identity_admin_token: str = Field(default="")
    # Ручной справочник {"<key_id>": "Имя"} поверх автоматического.
    identity_overrides_file: str = Field(default="identities.json")
    identity_refresh_seconds: int = Field(default=300)

    # ─── Очередь движка модели ────────────────────────────────────────────────
    # Что опрашивать через GET /get_load: "имя=url,имя2=url2". У sglang своя
    # очередь под капотом (--max-running-requests), и она не совпадает с
    # очередью прокси. Пусто — опрос выключен.
    load_probe_targets: str = Field(default="")
    load_probe_interval_seconds: float = Field(default=2.0)

    # Тело запроса режется отдельным, куда большим лимитом: у агентов оно
    # доходит до сотен килобайт, и обрезка прятала как раз ту часть, ради
    # которой в лог и смотрят. Ответы по-прежнему ограничены max_body_kb.
    max_request_body_kb: int = Field(default=2048)

    # Capture toggles (the proxy still forwards everything either way).
    capture_request_body: bool = Field(default=True)
    capture_response_body: bool = Field(default=True)

    # ─── Вложения ─────────────────────────────────────────────────────────────
    # Картинки, документы, аудио и видео из запросов выносятся из тела на диск
    # и открываются в интерфейсе. Каталог очищается при каждом старте: буфер
    # записей живёт в памяти, и ссылаться на старые файлы после перезапуска
    # некому.
    capture_media: bool = Field(default=True)
    media_dir: str = Field(default="/tmp/weblogger-media")
    # Файл крупнее не сохраняется: в карточке будет причина.
    media_max_item_mb: int = Field(default=64)
    # Общий объём; сверх него вытесняются давно не встречавшиеся файлы.
    media_max_total_mb: int = Field(default=4096)

    @field_validator("upstream_base_url", mode="after")
    @classmethod
    def _strip_trailing_slash(cls, v: str) -> str:
        return v.strip().rstrip("/")

    @field_validator("dashboard_path", mode="after")
    @classmethod
    def _normalize_prefix(cls, v: str) -> str:
        v = "/" + v.strip().strip("/")
        return v.rstrip("/") or "/logger"

    @property
    def max_body_bytes(self) -> int:
        return max(1, self.max_body_kb) * 1024

    @property
    def max_request_body_bytes(self) -> int:
        return max(1, self.max_request_body_kb) * 1024


settings = Settings()
