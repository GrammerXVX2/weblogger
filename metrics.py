"""Best-effort extraction of token / latency metrics from upstream responses.

Handles three shapes seen behind the liteProxy:
  * Ollama-style JSON  -> prompt_eval_count / eval_count / total_duration (ns)
  * OpenAI-style JSON  -> usage.prompt_tokens / usage.completion_tokens
  * Ollama NDJSON stream -> concatenated message.content, counts on last line
"""
from __future__ import annotations

import json
from typing import Any


def _as_int(value: Any) -> int | None:
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if n >= 0 else None


def _metrics_from_obj(obj: dict[str, Any]) -> dict[str, Any]:
    metrics: dict[str, Any] = {}

    prompt = _as_int(obj.get("prompt_eval_count"))
    eval_count = _as_int(obj.get("eval_count"))

    usage = obj.get("usage")
    if isinstance(usage, dict):
        if prompt is None:
            prompt = _as_int(usage.get("prompt_tokens"))
        if eval_count is None:
            eval_count = _as_int(usage.get("completion_tokens"))

    if prompt is not None:
        metrics["prompt_tokens"] = prompt
    if eval_count is not None:
        metrics["eval_tokens"] = eval_count

    total_ns = _as_int(obj.get("total_duration"))
    if total_ns:
        metrics["total_duration_ms"] = round(total_ns / 1e6, 1)

    eval_ns = _as_int(obj.get("eval_duration"))

    done_reason = obj.get("done_reason") or obj.get("finish_reason")
    if isinstance(done_reason, str) and done_reason:
        metrics["done_reason"] = done_reason

    # tokens / second — prefer eval_duration, fall back to total_duration
    if eval_count:
        secs = None
        if eval_ns:
            secs = eval_ns / 1e9
        elif total_ns:
            secs = total_ns / 1e9
        if secs and secs > 0:
            metrics["tokens_per_sec"] = round(eval_count / secs, 1)

    # Собранный текст ответа для Conversation-вкладки (не-стримовые ответы).
    # Anthropic: content = список блоков (text/thinking/tool_use); OpenAI:
    # choices[0].message.content; Ollama: message.content / response.
    pieces: list[str] = []
    content = obj.get("content")
    if isinstance(content, str) and content:
        pieces.append(content)
    elif isinstance(content, list):
        for b in content:
            if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str):
                pieces.append(b["text"])
    choices = obj.get("choices")
    if isinstance(choices, list) and choices:
        msg = choices[0].get("message") if isinstance(choices[0], dict) else None
        if isinstance(msg, dict) and isinstance(msg.get("content"), str) and msg["content"]:
            pieces.append(msg["content"])
    msg = obj.get("message")
    if isinstance(msg, dict) and isinstance(msg.get("content"), str) and msg["content"]:
        pieces.append(msg["content"])
    if isinstance(obj.get("response"), str) and obj["response"]:
        pieces.append(obj["response"])

    assembled = "\n".join(p for p in pieces if p).strip()
    if assembled:
        metrics["assembled_text"] = assembled

    return metrics


def _summarize_ndjson(text: str) -> dict[str, Any]:
    """Concatenate streamed assistant content and read counts from final line."""
    pieces: list[str] = []
    last_obj: dict[str, Any] | None = None
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        # SSE framing ("data: {...}") just in case
        if line.startswith("data:"):
            line = line[5:].strip()
        if line == "[DONE]":
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue
        last_obj = obj
        msg = obj.get("message")
        if isinstance(msg, dict) and isinstance(msg.get("content"), str):
            pieces.append(msg["content"])
        elif isinstance(obj.get("response"), str):
            pieces.append(obj["response"])

    metrics: dict[str, Any] = {"streamed": True}
    if last_obj is not None:
        metrics.update(_metrics_from_obj(last_obj))
    assembled = "".join(pieces)
    if assembled:
        metrics["assembled_text"] = assembled
    return metrics


def extract_metrics(content_type: str, text: str) -> dict[str, Any]:
    """Return a small metrics dict from a (possibly truncated) response body."""
    if not text:
        return {}
    ct = (content_type or "").lower()

    if "ndjson" in ct or "event-stream" in ct:
        return _summarize_ndjson(text)

    stripped = text.lstrip()
    if stripped.startswith("{"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict):
                return _metrics_from_obj(obj)
        except json.JSONDecodeError:
            # Truncated JSON (body cap hit) — fall through to NDJSON heuristic.
            pass

    # Multiple JSON lines without an explicit ndjson content-type.
    if "\n" in stripped and stripped.startswith("{"):
        return _summarize_ndjson(text)

    return {}
