# WebLogger

Прозрачный логирующий шлюз для **liteProxy** (LiteLLM-style прокси). Отдельный
микросервис: ставится **перед** прокси, проксирует трафик «как есть» и в
реальном времени показывает на стильном дашборде, **с каких адресов** какие
запросы приходят, **тело запроса**, **ответ модели** и **метрики**.

```
LLM-клиенты ──▶  WebLogger  ──▶  liteProxy  ──▶  vLLM / upstream
                  (:11430)        (:11434)
                     │
                     └──▶  Дашборд:  http://<host>:11430/logger
```

Прокси при этом **не модифицируется** — WebLogger полностью самостоятелен.

Дашборд — премиум SPA на **React + TypeScript + Vite + Tailwind**
(Framer Motion, Recharts, react-virtuoso, zustand). Бэкенд — FastAPI.

## Возможности

- **Real-time поток** запросов через WebSocket (без перезагрузок),
  виртуализованная лента выдерживает высокий поток.
- **Адрес клиента** — реальный IP с учётом `X-Forwarded-For` / `X-Real-IP`.
- **Тело запроса** и **ответ модели** с подсветкой JSON, копированием,
  сборкой текста из стримингового NDJSON.
- **Метрики**: статус, общая задержка, TTFB, prompt/eval токены,
  throughput (tok/s), `done_reason`, размеры тел.
- **Анти-спам троттлинг**: настраиваемая задержка между обновлениями
  (слайдер в UI, по умолчанию 400 мс) — всплески трафика батчатся.
- Фильтры по статусу/строке поиска, пауза live-ленты, живой график
  активности (req/min), средняя задержка и throughput, счётчики ошибок.
- Стриминг ответов не буферизуется — токены доходят до клиента вживую,
  логгер лишь снимает копию.

## Быстрый старт (Docker)

```bash
cp .env.example .env          # при необходимости поправьте UPSTREAM_BASE_URL
docker compose up -d --build
```

Откройте дашборд: **http://localhost:11430/logger**
Направьте LLM-клиентов на `http://localhost:11430` (вместо адреса прокси).
Multi-stage Dockerfile сам собирает React-фронтенд — Node на хосте не нужен.

## Запуск без Docker

Сначала соберите фронтенд (нужен Node ≥ 18), затем запустите бэкенд:

```bash
# 1) собрать дашборд (результат кладётся в ./web)
cd frontend && npm install && npm run build && cd ..

# 2) бэкенд
pip install -r requirements.txt
# Windows PowerShell:  $env:UPSTREAM_BASE_URL="http://127.0.0.1:11435"
uvicorn app:app --host 0.0.0.0 --port 9180
# дашборд:  http://localhost:9180/logger
```

Если `./web` не собран, бэкенд отдаст подсказку о необходимости сборки.

### Разработка фронтенда

```bash
cd frontend
npm run dev        # Vite dev-сервер с HMR (порт 5173)
```

В dev-режиме фронтенд берёт WS/API с того же origin по пути `DASHBOARD_PATH`,
поэтому для живых данных проще тестировать на собранной версии за бэкендом.
Исходники — в `frontend/src`, продакшн-сборка — в `web/`.

## Конфигурация (`.env`)

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `UPSTREAM_BASE_URL` | `http://host.docker.internal:11434` | Адрес liteProxy, куда проксируется трафик |
| `UPSTREAM_TIMEOUT_SECONDS` | `600` | Таймаут одного запроса к upstream |
| `DASHBOARD_PATH` | `/logger` | Префикс дашборда/WS/API (всё прочее проксируется) |
| `BUFFER_SIZE` | `500` | Размер кольцевого буфера последних запросов |
| `FLUSH_INTERVAL_MS` | `400` | Мин. задержка между live-обновлениями (анти-спам) |
| `MAX_BODY_KB` | `64` | Лимит захвата тела на запись (форвард тел не режется) |
| `CAPTURE_REQUEST_BODY` / `CAPTURE_RESPONSE_BODY` | `true` | Захват тел |

## Подключение к liteProxy в Docker

Если прокси тоже в Docker — проще всего общая сеть:

```bash
docker network create llm-net
# подключите сервис lite-proxy к сети llm-net (networks: [llm-net])
# в .env:  UPSTREAM_BASE_URL=http://lite-proxy:11434
# раскомментируйте блок networks в docker-compose.yml
docker compose up -d --build
```

## Эндпоинты дашборда

| Метод | Путь | Назначение |
|---|---|---|
| `GET` | `/logger` | Дашборд (HTML) |
| `WS` | `/logger/ws` | Live-поток записей + изменение троттлинга |
| `GET` | `/logger/api/logs` | Снапшот буфера |
| `GET/POST` | `/logger/api/config` | Чтение/изменение `flush_interval_ms` |
| `POST` | `/logger/api/clear` | Очистить буфер |
| `GET` | `/logger/healthz` | Health-check |

Всё, что не начинается с `DASHBOARD_PATH`, прозрачно уходит на upstream.
