"""Проверка выноса вложений из тел запросов.

Запуск: python test_media.py (зависимостей кроме стандартной библиотеки нет).
"""
from __future__ import annotations

import base64
import io
import json
import math
import struct
import tempfile
import wave
import zlib

from capture import parse_request
from media import NOT_JSON, MediaStore, extract_media, resolve_mime


def png(w: int = 32, h: int = 32) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    raw = b"".join(
        b"\x00" + bytes(v for x in range(w) for v in (x * 8 % 256, y * 8 % 256, 128)) for y in range(h)
    )
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def wav(seconds: float = 0.2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(8000)
        frames = b"".join(struct.pack("<h", int(8000 * math.sin(i / 8))) for i in range(int(8000 * seconds)))
        wf.writeframes(frames)
    return buf.getvalue()


PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
PNG = png()
WAV = wav()
b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731

failures = 0


def check(name: str, cond: bool, detail: object = "") -> None:
    global failures
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else f"  → {detail}"))
    if not cond:
        failures += 1


def fresh_store(max_item: int = 1 << 20, max_total: int = 1 << 22) -> MediaStore:
    st = MediaStore()
    st.configure(tempfile.mkdtemp(prefix="wlmedia-"), max_item, max_total)
    return st


print("OpenAI: image_url data URI, input_audio, file, внешняя ссылка")
st = fresh_store()
body = {
    "model": "qwen38",
    "messages": [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": [
            {"type": "text", "text": "старое сообщение"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64(PNG)}},
        ]},
        {"role": "assistant", "content": "ответ"},
        {"role": "user", "content": [
            {"type": "text", "text": "что на картинке и в документе?"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64(PNG)}},
            {"type": "input_audio", "input_audio": {"data": b64(WAV), "format": "wav"}},
            {"type": "file", "file": {"filename": "отчёт.pdf", "file_data": "data:application/pdf;base64," + b64(PDF)}},
            {"type": "image_url", "image_url": {"url": "https://example.com/cat.jpg"}},
        ]},
    ],
}
raw = json.dumps(body).encode()
ex = extract_media(raw, "application/json", st)
kinds = [(m["kind"], m.get("in_prompt", False)) for m in ex.items]
check("найдено 4 уникальных вложения", len(ex.items) == 4, ex.items)
check("картинка дедуплицирована и приписана реплике человека",
      [m for m in ex.items if m["kind"] == "image" and m.get("stored")][0].get("in_prompt") is True
      and [m for m in ex.items if m["kind"] == "image" and m.get("stored")][0].get("repeats") == 2, ex.items)
check("аудио распознано как audio/wav", any(m["kind"] == "audio" and m["mime"] == "audio/wav" for m in ex.items), kinds)
check("pdf с именем", any(m["kind"] == "pdf" and m.get("name") == "отчёт.pdf" for m in ex.items), ex.items)
check("внешняя ссылка не хранится, но видна", any(m.get("remote") and m["url"].endswith("cat.jpg") and m["kind"] == "image" for m in ex.items), ex.items)
check("в теле для показа нет base64", ex.display is not None and b64(PNG)[:40] not in ex.display and "‹вложение: image" in ex.display)
check("тело для показа — валидный JSON", isinstance(json.loads(ex.display), dict))
check("исходные байты не тронуты", json.loads(raw) == body)
check("на диске 3 файла (картинка одна)", st.stats()["files"] == 3, st.stats())
got = st.get([m for m in ex.items if m["kind"] == "image" and m.get("stored")][0]["id"])
check("файл читается и совпадает", got is not None and got[1].read_bytes() == PNG)
info = parse_request(raw, {}, body=ex.body)
check("parse_request по разобранному телу находит реплику", info.get("user_prompt") == "что на картинке и в документе?", info)

print("Anthropic: image base64, document text, tool_result со скриншотом, url")
st = fresh_store()
body = {
    "model": "glm-5.2",
    "messages": [
        {"role": "user", "content": [
            {"type": "document", "title": "notes.md", "source": {"type": "text", "media_type": "text/markdown", "data": "# заметки\nтекст"}},
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b64(PNG)}},
            {"type": "text", "text": "посмотри"},
        ]},
        {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "screenshot", "input": {}}]},
        {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "t1", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": b64(png(8, 8))}},
            ]},
        ]},
    ],
}
ex = extract_media(json.dumps(body).encode(), "application/json", st)
doc = [m for m in ex.items if m["kind"] == "text"]
check("документ-текст сохранён как файл", len(doc) == 1 and doc[0]["name"] == "notes.md" and doc[0]["mime"] == "text/markdown", ex.items)
jpeg_claimed = [m for m in ex.items if m.get("message_index") == 0 and m["kind"] == "image"]
check("PNG, заявленный как jpeg, остаётся картинкой", len(jpeg_claimed) == 1 and jpeg_claimed[0]["mime"] == "image/jpeg", jpeg_claimed)
tool = [m for m in ex.items if m.get("from_tool")]
check("скриншот из tool_result помечен from_tool", len(tool) == 1 and tool[0]["kind"] == "image", ex.items)
check("реплика человека — сообщение 0 (последнее не-инструментальное)", all(m.get("in_prompt") for m in ex.items if m.get("message_index") == 0))
check("порядок по сообщениям", [m.get("message_index") for m in ex.items] == sorted(m.get("message_index") for m in ex.items))

print("Ollama: images голым base64, /api/generate")
st = fresh_store()
ex = extract_media(json.dumps({"model": "qwen38", "messages": [{"role": "user", "content": "что тут?", "images": [b64(PNG)]}]}).encode(), "application/json", st)
check("картинка Ollama найдена по сигнатуре", len(ex.items) == 1 and ex.items[0]["mime"] == "image/png" and ex.items[0].get("in_prompt"), ex.items)
ex = extract_media(json.dumps({"model": "qwen38", "prompt": "опиши", "images": [b64(PNG)]}).encode(), "application/json", st)
check("/api/generate: картинка в корне", len(ex.items) == 1 and ex.items[0].get("in_prompt"), ex.items)

print("Прочее: data URI в произвольном поле, multipart, сырое тело, лимиты")
st = fresh_store()
ex = extract_media(json.dumps({"custom": {"attachment": "data:audio/wav;base64," + b64(WAV)}}).encode(), "application/json", st)
check("data URI в неизвестном поле", len(ex.items) == 1 and ex.items[0]["kind"] == "audio", ex.items)

boundary = "XyZ"
mp = (
    f"--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper\r\n"
    f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
).encode() + WAV + f"\r\n--{boundary}--\r\n".encode()
ex = extract_media(mp, f"multipart/form-data; boundary={boundary}", st)
check("multipart: файл и поле", len(ex.items) == 1 and ex.items[0]["name"] == "voice.wav" and json.loads(ex.display)["model"] == "whisper", (ex.items, ex.display))
check("multipart: байты файла точные", st.get(ex.items[0]["id"])[1].read_bytes() == WAV)
check("multipart: не JSON", ex.body is NOT_JSON)

ex = extract_media(PDF, "application/pdf", st)
check("сырое тело pdf", len(ex.items) == 1 and ex.items[0]["kind"] == "pdf" and ex.display.startswith("‹вложение"), ex.items)

small = fresh_store(max_item=1024, max_total=4096)
ex = extract_media(json.dumps({"messages": [{"role": "user", "content": [{"type": "input_audio", "input_audio": {"data": b64(WAV), "format": "wav"}}]}]}).encode(), "application/json", small)
check("больше лимита на файл: не сохранён, причина есть, из тела всё равно вынут",
      ex.items[0]["stored"] is False and "лимит" in ex.items[0]["reason"] and b64(WAV)[:40] not in ex.display, ex.items)

evict = fresh_store(max_item=2048, max_total=3000)
ids = [evict.put(bytes([i]) * 1400, "application/octet-stream")[0] for i in range(3)]
check("вытеснение: старейший удалён, свежий на месте",
      evict.get(ids[0]) is None and evict.get(ids[2]) is not None and evict.stats()["bytes"] <= 3000, evict.stats())

check("resolve_mime: docx по имени, хоть сигнатура zip",
      resolve_mime(b"PK\x03\x04rest", None, "a.docx").endswith("wordprocessingml.document"))
check("resolve_mime: аудио, подписанное картинкой, — аудио", resolve_mime(WAV, "image/png", None) == "audio/wav")

print("Без вложений тело не переписывается")
ex = extract_media(json.dumps({"messages": [{"role": "user", "content": "привет"}]}).encode(), "application/json", fresh_store())
check("display = None, items пуст", ex.display is None and ex.items == [])
ex = extract_media(b"not json", "application/json", fresh_store())
check("мусор не роняет разбор", ex.items == [] and ex.body is NOT_JSON)

print()
print("ИТОГ:", "всё прошло" if failures == 0 else f"провалов: {failures}")
raise SystemExit(1 if failures else 0)
