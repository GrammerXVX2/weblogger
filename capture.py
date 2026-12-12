"""Извлечение смысла из тел запросов и потоковых ответов.

Четыре задачи, которые не решает простое сохранение тела:

1. **Запрос человека без обвязки агента.** ZCode шлёт весь разговор целиком:
   системный промпт, определения инструментов, всю историю и результаты
   вызовов. В логе интересна одна строка — что человек написал. Разбор идёт
   по полному телу, до обрезки для показа: полезное часто оказывается за
   границей 64 КБ (наблюдались запросы по 166 КБ).

2. **Чистота реплики.** Даже в сообщении роли `user` бывает нечеловеческое:
   блоки `<system-reminder>...</system-reminder>` (напоминания агента самому
   себе), оглавление окружения вида `# Environment ...` перед вопросом,
   целиком такие сообщения приходят от сабагентов и системных уведомлений.
   Они вычищаются до обрезки для показа; если после чистки ничего не
   осталось, запрос помечается ``synthetic`` — это шум агента, а не реплика.

3. **Цикл инструментов и сабагенты.** Один ход человека разворачивается в
   несколько запросов к модели, а часть запросов порождается сабагентами и
   уведомлениями. Продолжение цикла узнаётся по последнему сообщению: в
   Anthropic-формате оно от роли `user`, но состоит из блоков `tool_result`,
   а не текста. Шумовые запросы наследуют ход последней реплики человека от
   того же клиента — иначе сабагенты рассыпаются на отдельные строки.

4. **Метрики потока.** Токены приходят в последнем событии SSE, а тело для
   показа обрезано — поэтому поток разбирается на лету, по мере прохождения
   чанков, а не постфактум из усечённого буфера.
"""
from __future__ import annotations

import json
import re
import time
from typing import Any

# Сколько символов запроса человека держать в записи.
_PROMPT_CAP = 4000

# Тело ещё не разобрано — parse_request разберёт его сам.
_UNPARSED: Any = object()

# Блок-напоминание агента самому себе: <system-reminder>…</system-reminder>,
# в том числе с тегом в несколько строк и любым регистром. Нежадно, с
# переводами строк внутри.
_SYSTEM_REMINDER_RE = re.compile(
    r"<system-reminder>.*?</system-reminder>", re.DOTALL | re.IGNORECASE
)

# Оглавление окружения, которым ZCode открывает реплику: строка, начинающаяся
# с `# Environment`, до первой пустой строки (или до конца текста). Вычищается,
# только если после неё остаётся человеческий текст — иначе это всё, что было
# в сообщении, и сообщение целиком не человеческое.
_ENVIRONMENT_BLOCK_RE = re.compile(
    r"^[ \t]*#[ \t]*Environment\b.*?(?=\n\s*\n|\s*\Z)", re.DOTALL | re.IGNORECASE
)

# Сколько времени шумовой запрос (сабагент, уведомление) наследует ход
# последней реплики человека от того же клиента.
_TURN_INHERIT_SECONDS = 30 * 60


def _text_from_content(content: Any) -> str:
    """Собрать текст сообщения, игнорируя служебные блоки.

    Anthropic-сообщение — список блоков: `text`, `tool_use`, `tool_result`,
    `thinking`, `image`. Человеку принадлежит только `text`.
    """
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text":
            text = block.get("text")
            if isinstance(text, str) and text.strip():
                parts.append(text)
    return "\n".join(parts)


def _is_tool_turn(message: Any) -> bool:
    """Это сообщение — результат работы инструмента, а не реплика человека?"""
    if not isinstance(message, dict):
        return False
    content = message.get("content")
    if not isinstance(content, list):
        return False
    kinds = {b.get("type") for b in content if isinstance(b, dict)}
    # Достаточно наличия tool_result: текстовых блоков рядом обычно нет,
    # а если есть — это всё равно продолжение цикла, а не новый ход.
    return "tool_result" in kinds


def _strip_agent_noise(text: str) -> str:
    """Вычистить служебную обвязку из текста реплики.

    Убирается:
    - блоки `<system-reminder>…</system-reminder>` в любом месте текста —
      напоминания, которыми агент сопровождает и свои вопросы, и чистый шум;
    - оглавление окружения `# Environment …` в начале текста — но только если
      после него что-то осталось: когда это единственное содержимое, текст
      не человеческий, и это решает extract_human_prompt, а не чистильщик.
    """
    cleaned = _SYSTEM_REMINDER_RE.sub("", text)
    cleaned = _ENVIRONMENT_BLOCK_RE.sub("", cleaned, count=1)
    return cleaned.strip()


def _human_text_from_message(message: Any) -> str | None:
    """Текст сообщения после чистки, либо None, если человеческого нет."""
    text = _text_from_content(message.get("content") if isinstance(message, dict) else None)
    cleaned = _strip_agent_noise(text)
    return cleaned or None


def extract_human_prompt(body: Any) -> str | None:
    """Чистая реплика человека из разобранного тела запроса.

    Пригодно для показа: без системных напоминаний и оглавления окружения,
    обрезано до _PROMPT_CAP. Возвращает None, если человеческой реплики в
    теле нет — запрос порождён агентом (шаг цикла инструментов, сабагент,
    системное уведомление), и в ленте он должен значиться шумом, а не
    фальшивым вопросом.

    Смотрится последнее сообщение запроса: ZCode пересылает всю историю, и
    реплика из середины истории — не то, что человек спрашивает сейчас.
    Ход, в котором история кончается результатом инструмента или
    напоминанием, — это шаг цикла или сабагент, а не новый вопрос.
    """
    if not isinstance(body, dict):
        return None
    messages = body.get("messages")
    if not isinstance(messages, list):
        # Ollama /api/embed и /api/generate: осмысленный текст лежит плоско,
        # обвязки агента в нём обычно нет, но чистка не повредит.
        for field in ("prompt", "input", "text"):
            val = body.get(field)
            if isinstance(val, str) and val.strip():
                cleaned = _strip_agent_noise(val)
                if cleaned:
                    return cleaned[:_PROMPT_CAP]
        return None
    if not messages:
        return None
    # Реплика этого запроса — его последнее сообщение, если оно от человека:
    # роль user, не tool_result и после чистки остался человеческий текст.
    last = messages[-1]
    if not isinstance(last, dict) or last.get("role") != "user" or _is_tool_turn(last):
        return None
    text = _human_text_from_message(last)
    return text[:_PROMPT_CAP] if text else None


def _zcode_session_id(body: dict[str, Any]) -> str | None:
    """Вытащить session_id, который ZCode прячет в metadata.user_id.

    Поле приходит строкой с вложенным JSON:
    {"metadata": {"user_id": "{\\"device_id\\": ..., \\"session_id\\": ...}"}}
    """
    meta = body.get("metadata")
    if not isinstance(meta, dict):
        return None
    raw = meta.get("user_id")
    if isinstance(raw, dict):
        sid = raw.get("session_id")
        return str(sid) if sid else None
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        inner = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if isinstance(inner, dict):
        sid = inner.get("session_id")
        return str(sid) if sid else None
    return None


def parse_request(raw: bytes, headers: Any = None, body: Any = _UNPARSED) -> dict[str, Any]:
    """Разобрать тело запроса: что спросил человек и к какому ходу это относится.

    Параметры:
    - raw: полное тело запроса (до обрезки для показа).
    - headers: заголовки запроса; читаются x-query-id / x-turn-id / x-session-id.
    - body: уже разобранный JSON, если он есть — большие тела не разбираются дважды.

    Выходные данные:
    - Словарь с полями user_prompt, synthetic, session_id, turn_id,
      is_tool_step, messages_count, tools_count, tool_results_count,
      system_chars. Пустой словарь, если тело не разобралось.
    - user_prompt — чистая реплика человека (extract_human_prompt); None,
      если человеческой реплики нет.
    - synthetic — True, если запрос порождён агентом: шаг цикла инструментов,
      сабагент или уведомление без человеческого текста.
    """
    out: dict[str, Any] = {}

    # Заголовки читаем всегда — даже если тело не JSON.
    if headers is not None:
        for name in ("x-query-id", "x-turn-id", "x-request-id"):
            val = headers.get(name)
            if val:
                out["turn_id"] = str(val)
                break
        sid = headers.get("x-session-id")
        if sid:
            out["session_id"] = str(sid)

    if body is _UNPARSED:
        if not raw:
            return out
        try:
            body = json.loads(raw)
        except (TypeError, ValueError, UnicodeDecodeError):
            return out
    if not isinstance(body, dict):
        return out

    session_id = _zcode_session_id(body)
    if session_id:
        out["session_id"] = session_id

    messages = body.get("messages")
    if not isinstance(messages, list):
        # Ollama /api/embed и /api/generate: осмысленный текст лежит плоско.
        prompt = extract_human_prompt(body)
        if prompt:
            out["user_prompt"] = prompt
        return out

    tools = body.get("tools")
    out["messages_count"] = len(messages)
    out["tools_count"] = len(tools) if isinstance(tools, list) else 0

    system = body.get("system")
    if isinstance(system, str):
        out["system_chars"] = len(system)
    elif isinstance(system, list):
        out["system_chars"] = sum(
            len(b.get("text", "")) for b in system if isinstance(b, dict)
        )

    tool_results = 0
    for m in messages:
        if _is_tool_turn(m):
            tool_results += 1
    out["tool_results_count"] = tool_results

    last = messages[-1] if messages else None
    out["is_tool_step"] = _is_tool_turn(last)

    # Реплика человека — то, что осталось после чистки служебной обвязки.
    prompt = extract_human_prompt(body)
    if prompt:
        out["user_prompt"] = prompt
    else:
        # Человеческого текста нет: шаг цикла, сабагент или уведомление.
        # В ленте это шум, а не фальшивый вопрос.
        out["synthetic"] = True

    return out


class StreamAccumulator:
    """Разбор SSE/NDJSON по мере поступления чанков.

    Зачем на лету: токены приходят в последнем событии потока, а тело для
    показа обрезается на 64 КБ — из 157 наблюдавшихся стримов 44 были усечены,
    и метрики терялись целиком. Здесь состояние копится по ходу, поэтому
    обрезка показа на метрики не влияет.

    Поддерживаются три формата:
    - Anthropic: message_start.usage.input_tokens, message_delta.usage.
      output_tokens, content_block_delta.delta.{text,thinking}.
    - OpenAI: choices[].delta.content, финальный usage.
    - Ollama NDJSON: message.content / response, счётчики в последней строке.
    """

    def __init__(self) -> None:
        self._buf = ""
        self._text: list[str] = []
        self._thinking_chars = 0
        self.input_tokens: int | None = None
        self.output_tokens: int | None = None
        self.finish_reason: str | None = None
        self.events = 0
        self.total_duration_ns: int | None = None
        self.eval_duration_ns: int | None = None

    def feed(self, chunk: bytes) -> None:
        """Скормить очередной кусок ответа."""
        if not chunk:
            return
        self._buf += chunk.decode("utf-8", errors="replace")
        # Обрабатываем только завершённые строки; хвост ждёт следующего чанка.
        *lines, self._buf = self._buf.split("\n")
        for line in lines:
            self._consume_line(line)

    def close(self) -> None:
        """Дочитать остаток буфера (поток мог закончиться без перевода строки)."""
        if self._buf.strip():
            self._consume_line(self._buf)
        self._buf = ""

    def _consume_line(self, line: str) -> None:
        line = line.strip()
        if not line or line.startswith("event:") or line.startswith(":"):
            return
        if line.startswith("data:"):
            line = line[5:].strip()
        if not line or line == "[DONE]":
            return
        try:
            obj = json.loads(line)
        except (TypeError, ValueError):
            return
        if not isinstance(obj, dict):
            return
        self.events += 1
        self._consume_obj(obj)

    def _consume_obj(self, obj: dict[str, Any]) -> None:
        kind = obj.get("type")

        # ── Anthropic ────────────────────────────────────────────────────────
        if kind == "message_start":
            msg = obj.get("message")
            if isinstance(msg, dict):
                self._take_usage(msg.get("usage"))
            return
        if kind == "content_block_delta":
            delta = obj.get("delta")
            if isinstance(delta, dict):
                if isinstance(delta.get("text"), str):
                    self._text.append(delta["text"])
                elif isinstance(delta.get("thinking"), str):
                    # Размышления в ответ не входят, но их объём полезен.
                    self._thinking_chars += len(delta["thinking"])
            return
        if kind == "message_delta":
            self._take_usage(obj.get("usage"))
            delta = obj.get("delta")
            if isinstance(delta, dict) and isinstance(delta.get("stop_reason"), str):
                self.finish_reason = delta["stop_reason"]
            return

        # ── OpenAI ───────────────────────────────────────────────────────────
        choices = obj.get("choices")
        if isinstance(choices, list) and choices:
            first = choices[0]
            if isinstance(first, dict):
                delta = first.get("delta")
                if isinstance(delta, dict) and isinstance(delta.get("content"), str):
                    self._text.append(delta["content"])
                if isinstance(first.get("finish_reason"), str):
                    self.finish_reason = first["finish_reason"]

        # ── Ollama NDJSON + общий usage ──────────────────────────────────────
        msg = obj.get("message")
        if isinstance(msg, dict) and isinstance(msg.get("content"), str):
            self._text.append(msg["content"])
        elif isinstance(obj.get("response"), str):
            self._text.append(obj["response"])

        self._take_usage(obj.get("usage"))
        for field, attr in (
            ("prompt_eval_count", "input_tokens"),
            ("eval_count", "output_tokens"),
        ):
            val = obj.get(field)
            if isinstance(val, int) and val >= 0:
                setattr(self, attr, val)
        for field, attr in (
            ("total_duration", "total_duration_ns"),
            ("eval_duration", "eval_duration_ns"),
        ):
            val = obj.get(field)
            if isinstance(val, int) and val > 0:
                setattr(self, attr, val)
        if isinstance(obj.get("done_reason"), str):
            self.finish_reason = obj["done_reason"]

    def _take_usage(self, usage: Any) -> None:
        if not isinstance(usage, dict):
            return
        # Anthropic отдаёт input_tokens/output_tokens, OpenAI —
        # prompt_tokens/completion_tokens. Берём первое непустое.
        for key in ("input_tokens", "prompt_tokens"):
            val = usage.get(key)
            if isinstance(val, int) and val >= 0:
                self.input_tokens = val
                break
        for key in ("output_tokens", "completion_tokens"):
            val = usage.get(key)
            if isinstance(val, int) and val >= 0:
                # Anthropic досылает output_tokens в message_delta — итоговое
                # значение перекрывает промежуточное.
                self.output_tokens = val
                break

    def metrics(self, duration_ms: float | None = None) -> dict[str, Any]:
        """Собрать метрики потока."""
        out: dict[str, Any] = {"streamed": True, "stream_events": self.events}
        if self.input_tokens is not None:
            out["prompt_tokens"] = self.input_tokens
        if self.output_tokens is not None:
            out["eval_tokens"] = self.output_tokens
        if self.finish_reason:
            out["done_reason"] = self.finish_reason
        if self._thinking_chars:
            out["thinking_chars"] = self._thinking_chars
        text = "".join(self._text)
        if text:
            out["assembled_text"] = text
        if self.total_duration_ns:
            out["total_duration_ms"] = round(self.total_duration_ns / 1e6, 1)

        secs = None
        if self.eval_duration_ns:
            secs = self.eval_duration_ns / 1e9
        elif self.total_duration_ns:
            secs = self.total_duration_ns / 1e9
        elif duration_ms:
            secs = duration_ms / 1000
        if self.output_tokens and secs and secs > 0:
            out["tokens_per_sec"] = round(self.output_tokens / secs, 1)
        return out


class TurnTracker:
    """Присваивает запросам номер хода: реплика + цикл инструментов + сабагенты.

    Один ход человека разворачивается в много запросов к модели: первый несёт
    его реплику, дальше идут шаги цикла с результатами инструментов, а между
    ними — запросы от сабагентов и системных уведомлений, в которых
    человеческой реплики нет. Всем им выдаётся общий `turn_key`, чтобы в
    ленте это была одна строка, а не десяток разных.

    Правила:
    - запрос с явным turn_id от клиента — свой ход по этому id;
    - реплика человека (есть чистый текст, не synthetic) открывает новый ход;
    - шаг цикла инструментов (is_tool_step) продолжает текущий ход сессии;
    - шумовой запрос (synthetic) наследует ход последней реплики того же
      клиента (client_ip + key_id) за последние 30 минут; если наследовать
      не у кого — получает собственный ключ с префиксом "auto-".

    Ключ считается на сервере, а не в интерфейсе, чтобы буфер и живая лента
    группировались одинаково, а перезагрузка страницы ничего не меняла.
    """

    def __init__(self, max_sessions: int = 500) -> None:
        self._turn_no: dict[str, int] = {}
        # Последняя реплика человека по клиенту: (client_ip, key_id) →
        # {"key": turn_key, "ts": time.time()}.
        self._last_human: dict[tuple[str, str], dict[str, Any]] = {}
        # Счётчик запросов внутри хода: turn_key → сколько уже было.
        self._seqs: dict[str, int] = {}
        self._max = max_sessions

    @staticmethod
    def _client_of(info: dict[str, Any], fallback: str) -> tuple[str, str]:
        return (str(info.get("client_ip") or fallback), str(info.get("key_id") or ""))

    def _next_key(self, session: str) -> tuple[str, bool]:
        if len(self._turn_no) >= self._max:
            self._turn_no.clear()
        self._turn_no[session] = self._turn_no.get(session, 0) + 1
        return f"{session}#{self._turn_no[session]}", True

    def _remember_human(
        self, client: tuple[str, str], key: str, now: float | None = None
    ) -> None:
        if len(self._last_human) >= self._max:
            # Выцеживаем протухшие записи, вместо того чтобы чистить всё.
            cutoff = (now if now is not None else time.time()) - _TURN_INHERIT_SECONDS
            stale = [c for c, v in self._last_human.items() if v["ts"] < cutoff]
            for c in stale:
                del self._last_human[c]
            if len(self._last_human) >= self._max:
                self._last_human.clear()
        self._last_human[client] = {"key": key, "ts": now if now is not None else time.time()}

    def assign(
        self,
        info: dict[str, Any],
        fallback: str,
        now: float | None = None,
    ) -> tuple[str, bool]:
        """Вернуть (turn_key, начался ли новый ход).

        Параметры:
        - info: результат parse_request (+ client_ip, key_id при наличии).
        - fallback: чем заменить session_id, если ZCode его не прислал
          (обычно адрес клиента) — иначе все безымянные слиплись бы в один ход.
        - now: подменяемое время (для тестов).
        """
        # Явный идентификатор хода от клиента важнее любых догадок.
        explicit = info.get("turn_id")
        if explicit:
            key = f"t:{explicit}"
            # Реплика и шаги цикла с одним turn_id — тоже ход человека.
            self._remember_human(self._client_of(info, fallback), key, now)
            return key, True

        client = self._client_of(info, fallback)
        session = str(info.get("session_id") or fallback)
        synthetic = bool(info.get("synthetic"))
        is_step = bool(info.get("is_tool_step"))

        # Шум агента — сабагент, уведомление, чистый tool_result без реплики:
        # наследуем ход последней реплики этого клиента, пока она свежая.
        if synthetic or not info.get("user_prompt"):
            recent = self._last_human.get(client)
            if recent and (now if now is not None else time.time()) - recent["ts"] <= _TURN_INHERIT_SECONDS:
                return recent["key"], False
            # Наследовать нечего — свой ход, помеченный как автоматический.
            if len(self._turn_no) >= self._max:
                self._turn_no.clear()
            self._turn_no[session] = self._turn_no.get(session, 0) + 1
            return f"auto-{session}#{self._turn_no[session]}", True

        if not is_step or session not in self._turn_no:
            key, started = self._next_key(session)
            self._remember_human(client, key, now)
            return key, started

        key = f"{session}#{self._turn_no[session]}"
        self._remember_human(client, key, now)
        return key, False

    def next_seq(self, turn_key: str) -> int:
        """Порядковый номер запроса внутри хода: 0 у реплики человека."""
        seq = self._seqs.get(turn_key, 0)
        self._seqs[turn_key] = seq + 1
        if len(self._seqs) > self._max:
            self._seqs.clear()
            self._seqs[turn_key] = seq + 1
        return seq

    def count(self, turn_key: str) -> int:
        """Сколько запросов этого хода уже открыто — размер хода «сейчас»."""
        return self._seqs.get(turn_key, 0)
