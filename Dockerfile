# ─── Stage 1: build the React dashboard ──────────────────────────────────────
FROM node:20-alpine AS web
WORKDIR /fe
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci || npm install
COPY frontend/ ./
# vite.config.ts builds into ../web  →  /web
RUN npm run build

# ─── Stage 2: python runtime ──────────────────────────────────────────────────
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Backend source
# Все модули разом: поимённый список трижды приводил к падению контейнера —
# новый файл в него не попадал, образ собирался, а импорт рушился.
COPY *.py ./
# Built dashboard from stage 1
COPY --from=web /web ./web

# Run as an unprivileged user.
RUN useradd -r -u 10001 appuser && chown -R appuser /app
USER appuser

EXPOSE 9180

# NOTE: keep a SINGLE worker — the live buffer / WebSocket fan-out is in-process
# state and is not shared across workers.
HEALTHCHECK --interval=15s --timeout=4s --start-period=8s --retries=5 \
    CMD python -c "import urllib.request,os; p=os.environ.get('DASHBOARD_PATH','/logger'); urllib.request.urlopen('http://127.0.0.1:9180'+p+'/healthz', timeout=3)" || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9180"]
