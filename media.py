"""Вложения из тел запросов: картинки, документы, аудио и видео.

Зачем отдельно от тела. Картинка в запросе — base64-строка на мегабайты. В
записи лога она делала тело нечитаемым, упиралась в лимит захвата (обрезанный
JSON уже не разбирается) и уезжала целиком в каждый WebSocket-кадр. Здесь
вложение вынимается из тела, декодируется и кладётся на диск, а в теле для
показа остаётся короткая метка. Интерфейс получает список вложений и тянет
сами файлы отдельной ссылкой — только когда их действительно открывают.

Хранилище адресуется хешем содержимого: ZCode в каждом шаге цикла
инструментов пересылает всю историю, и одна картинка приходит десятки раз —
на диске она лежит одна.

Форматы:
- OpenAI: image_url / input_image, input_audio, video_url, audio_url,
  file / input_file (file_data).
- Anthropic: блоки image / document с source base64, url или text, в том
  числе внутри tool_result.
- Ollama: поле images (голый base64) в сообщении или в корне /api/generate.
- multipart/form-data и «сырое» тело с типом image/*, audio/*, video/*, pdf.
- Любая длинная строка data:...;base64, в остальных местах тела.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import mimetypes
import os
import shutil
import threading
import time
import urllib.parse
from dataclasses import dataclass, field
from email.parser import BytesParser
from email.policy import HTTP
from pathlib import Path
from typing import Any

from capture import _is_tool_turn

# Разобранного JSON нет: тело не JSON вовсе (multipart, бинарь, мусор).
NOT_JSON: Any = object()

# Строку data: в произвольном месте тела считаем вложением только начиная с
# этой длины: короткие — служебные заглушки, выносить их незачем.
_GENERIC_DATA_URI_MIN = 256
_MAX_DEPTH = 64

_AUDIO_FORMATS = {
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "ogg": "audio/ogg",
    "flac": "audio/flac",
    "m4a": "audio/mp4",
    "aac": "audio/aac",
    "webm": "audio/webm",
    "opus": "audio/ogg",
    "pcm16": "audio/pcm",
}

_TEXTUAL = {
    "application/json",
    "application/x-ndjson",
    "application/xml",
    "application/yaml",
    "application/x-yaml",
    "application/javascript",
    "application/sql",
    "application/csv",
    "application/x-sh",
}

_GENERIC_MIME = {"", "application/octet-stream", "binary/octet-stream"}


def kind_of(mime: str) -> str:
    """Как показывать файл: image, audio, video, pdf, text или file."""
    m = mime.lower()
    if m.startswith("image/"):
        return "image"
    # Сырой PCM браузер не проигрывает — это просто файл.
    if m in ("audio/pcm", "audio/l16"):
        return "file"
    if m.startswith("audio/"):
        return "audio"
    if m.startswith("video/"):
        return "video"
    if m == "application/pdf":
        return "pdf"
    if m.startswith("text/") or m in _TEXTUAL or m.endswith(("+json", "+xml")):
        return "text"
    return "file"


def _sniff(data: bytes) -> str | None:
    """Определить тип по сигнатуре: Ollama и часть клиентов тип не присылают."""
    h = data[:16]
    if h.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if h.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if h[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if h[:4] == b"RIFF":
        return {b"WEBP": "image/webp", b"WAVE": "audio/wav", b"AVI ": "video/x-msvideo"}.get(h[8:12])
    if h.startswith(b"%PDF"):
        return "application/pdf"
    if h.startswith(b"OggS"):
        return "audio/ogg"
    if h.startswith(b"fLaC"):
        return "audio/flac"
    if h[4:8] == b"ftyp":
        brand = h[8:12]
        if brand in (b"M4A ", b"M4B "):
            return "audio/mp4"
        if brand == b"avif":
            return "image/avif"
        if brand in (b"heic", b"heix", b"mif1"):
            return "image/heic"
        if brand == b"qt  ":
            return "video/quicktime"
        return "video/mp4"
    if h.startswith(b"\x1a\x45\xdf\xa3"):
        return "video/webm"
    if h.startswith(b"ID3") or (len(h) > 1 and h[0] == 0xFF and (h[1] & 0xE0) == 0xE0):
        return "audio/mpeg"
    if h.startswith((b"II*\x00", b"MM\x00*")):
        return "image/tiff"
    if h.startswith(b"PK\x03\x04"):
        return "application/zip"
    return None


def _family(mime: str) -> str:
    return mime.split("/", 1)[0]


def resolve_mime(data: bytes, declared: str | None, name: str | None) -> str:
    """Тип файла: заявленный клиентом, по имени или по сигнатуре.

    Сигнатура побеждает, если заявлен другой класс файла: клиенты нередко
    подписывают PNG как image/jpeg — это не страшно, — но и аудио как
    картинку, а тогда плеер не появится вовсе.
    """
    claimed = (declared or "").split(";")[0].strip().lower()
    by_name = mimetypes.guess_type(name)[0] if name else None
    sniffed = _sniff(data)
    if claimed in _GENERIC_MIME:
        claimed = ""
    if sniffed == "application/zip" and by_name:
        # docx, xlsx, pptx, epub — всё это zip; имя точнее сигнатуры.
        sniffed = by_name
    if claimed:
        if sniffed and _family(sniffed) != _family(claimed) and sniffed != "application/zip":
            return sniffed
        return claimed
    return by_name or sniffed or "application/octet-stream"


def human_size(size: int) -> str:
    if size >= 1 << 20:
        return f"{size / (1 << 20):.1f} MB"
    if size >= 1 << 10:
        return f"{size / (1 << 10):.1f} KB"
    return f"{size} B"


def _b64(text: str) -> bytes | None:
    s = "".join(text.split())
    if not s:
        return None
    s += "=" * (-len(s) % 4)
    try:
        if "-" in s or "_" in s:
            return base64.urlsafe_b64decode(s)
        return base64.b64decode(s)
    except (binascii.Error, ValueError):
        return None


def _decode_data_uri(url: str) -> tuple[bytes, str | None, str | None] | None:
    """data:<mime>[;name=...][;base64],<данные> → (байты, тип, имя)."""
    head, sep, payload = url.partition(",")
    if not sep:
        return None
    parts = head[5:].split(";")
    mime = parts[0].strip().lower() or None
    is_b64 = False
    name = None
    for p in parts[1:]:
        p = p.strip()
        if p.lower() == "base64":
            is_b64 = True
        elif p.lower().startswith(("name=", "filename=")):
            name = urllib.parse.unquote(p.split("=", 1)[1]) or None
    if is_b64:
        data = _b64(payload)
        if data is None:
            return None
    else:
        data = urllib.parse.unquote_to_bytes(payload)
    return data, mime, name


# ─── Хранилище ────────────────────────────────────────────────────────────────


@dataclass
class _Stored:
    mime: str
    size: int
    last_seen: float


class MediaStore:
    """Файлы вложений на диске, адресованные хешем, с вытеснением старых."""

    def __init__(self) -> None:
        self._dir: Path | None = None
        self._items: dict[str, _Stored] = {}
        self._total = 0
        self._max_item = 64 << 20
        self._max_total = 4 << 30
        self._lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        return self._dir is not None

    def configure(self, directory: str, max_item_bytes: int, max_total_bytes: int) -> None:
        path = Path(directory)
        # Буфер записей живёт в памяти и после перезапуска пуст — ссылаться на
        # старые файлы некому, поэтому каталог начинается с чистого листа.
        shutil.rmtree(path, ignore_errors=True)
        path.mkdir(parents=True, exist_ok=True)
        with self._lock:
            self._dir = path
            self._items.clear()
            self._total = 0
            self._max_item = max(1, max_item_bytes)
            self._max_total = max(self._max_item, max_total_bytes)

    @property
    def max_item_bytes(self) -> int:
        return self._max_item

    def put(self, data: bytes, mime: str) -> tuple[str | None, str | None]:
        """Сохранить файл. Возвращает (id, причина отказа)."""
        if self._dir is None:
            return None, "хранилище вложений выключено"
        if len(data) > self._max_item:
            return None, f"больше лимита на файл ({human_size(self._max_item)})"
        media_id = hashlib.sha256(data).hexdigest()[:32]
        with self._lock:
            known = self._items.get(media_id)
            if known is not None:
                known.last_seen = time.time()
                return media_id, None
        target = self._dir / media_id
        tmp = self._dir / f".{media_id}.{threading.get_ident()}.tmp"
        try:
            tmp.write_bytes(data)
            os.replace(tmp, target)
        except OSError as exc:
            tmp.unlink(missing_ok=True)
            return None, f"не удалось записать: {exc.strerror or exc}"
        with self._lock:
            if media_id not in self._items:
                self._items[media_id] = _Stored(mime, len(data), time.time())
                self._total += len(data)
            self._evict_locked(keep=media_id)
        return media_id, None

    def _evict_locked(self, keep: str) -> None:
        if self._total <= self._max_total or self._dir is None:
            return
        for media_id, item in sorted(self._items.items(), key=lambda kv: kv[1].last_seen):
            if self._total <= self._max_total:
                break
            if media_id == keep:
                continue
            (self._dir / media_id).unlink(missing_ok=True)
            self._total -= item.size
            del self._items[media_id]

    def get(self, media_id: str) -> tuple[_Stored, Path] | None:
        with self._lock:
            item = self._items.get(media_id)
            if item is None or self._dir is None:
                return None
            item.last_seen = time.time()
            return item, self._dir / media_id

    def clear(self) -> None:
        with self._lock:
            if self._dir is not None:
                for media_id in self._items:
                    (self._dir / media_id).unlink(missing_ok=True)
            self._items.clear()
            self._total = 0

    def stats(self) -> dict[str, Any]:
        with self._lock:
            return {
                "files": len(self._items),
                "bytes": self._total,
                "max_bytes": self._max_total,
                "max_item_bytes": self._max_item,
            }


store = MediaStore()


# ─── Разбор тела ──────────────────────────────────────────────────────────────


@dataclass
class Extracted:
    # Вложения в порядке сообщений.
    items: list[dict[str, Any]] = field(default_factory=list)
    # Тело для показа, если из него что-то вынуто; None — показывать исходное.
    display: str | None = None
    # Разобранный JSON — чтобы parse_request не разбирал тело второй раз.
    body: Any = NOT_JSON


def _placeholder(item: dict[str, Any]) -> str:
    ref = f"id {item['id'][:12]}" if item.get("id") else "не сохранено"
    return f"‹вложение: {item['kind']} · {item['mime']} · {human_size(item['size'])} · {ref}›"


class _Walker:
    def __init__(self, media: MediaStore) -> None:
        self.store = media
        self.items: list[dict[str, Any]] = []
        self.changed = False
        # Где сейчас идёт обход: номер сообщения, роль, реплика ли это человека.
        self.ctx: dict[str, Any] = {}
        self._by_key: dict[str, dict[str, Any]] = {}

    def _record(self, key: str, item: dict[str, Any]) -> dict[str, Any]:
        known = self._by_key.get(key)
        if known is not None:
            # Та же картинка ещё раз в этом же запросе — одна карточка.
            known["repeats"] = known.get("repeats", 1) + 1
            return known
        item.update(self.ctx)
        item = {k: v for k, v in item.items() if v is not None}
        self._by_key[key] = item
        self.items.append(item)
        return item

    def blob(self, data: bytes, declared: str | None, name: str | None, source: str) -> str:
        mime = resolve_mime(data, declared, name)
        media_id, reason = self.store.put(data, mime)
        key = media_id or f"{source}:{len(data)}:{hashlib.sha1(data[:65536]).hexdigest()}"
        item = self._record(key, {
            "id": media_id,
            "kind": kind_of(mime),
            "mime": mime,
            "size": len(data),
            "name": name,
            "source": source,
            "stored": media_id is not None,
            "reason": reason,
        })
        self.changed = True
        return _placeholder(item)

    def url(self, url: str, hint: str, name: str | None, source: str) -> str | None:
        """Метка вместо встроенных данных; None — внешняя ссылка, тело не трогаем."""
        if url.startswith("data:"):
            parsed = _decode_data_uri(url)
            if parsed is None:
                return None
            data, mime, uri_name = parsed
            return self.blob(data, mime, name or uri_name, source)
        if url.startswith(("http://", "https://")):
            mime = mimetypes.guess_type(urllib.parse.urlsplit(url).path)[0]
            self._record(url, {
                "kind": kind_of(mime) if mime else hint,
                "mime": mime,
                "url": url,
                "name": name,
                "source": source,
                "stored": False,
                "remote": True,
            })
        return None

    def walk(self, node: Any, depth: int = 0) -> None:
        if depth > _MAX_DEPTH:
            return
        if isinstance(node, dict):
            self.visit(node, depth)
        elif isinstance(node, list):
            for i, value in enumerate(node):
                if isinstance(value, str):
                    replaced = self._generic(value)
                    if replaced is not None:
                        node[i] = replaced
                else:
                    self.walk(value, depth + 1)

    def _generic(self, value: str) -> str | None:
        if len(value) >= _GENERIC_DATA_URI_MIN and value.startswith("data:") and ";base64," in value[:256]:
            return self.url(value, "file", None, "data:")
        return None

    def visit(self, d: dict[str, Any], depth: int, skip: frozenset[str] = frozenset()) -> None:
        kind = d.get("type")
        done: set[str] = set(skip)

        if kind in ("image_url", "input_image", "video_url", "audio_url"):
            fname = "image_url" if kind in ("image_url", "input_image") else kind
            hint = {"image_url": "image", "input_image": "image"}.get(kind, kind.split("_")[0])
            val = d.get(fname)
            if isinstance(val, dict) and isinstance(val.get("url"), str):
                replaced = self.url(val["url"], hint, None, f"openai.{kind}")
                if replaced is not None:
                    val["url"] = replaced
                done.add(fname)
            elif isinstance(val, str):
                replaced = self.url(val, hint, None, f"openai.{kind}")
                if replaced is not None:
                    d[fname] = replaced
                done.add(fname)

        elif kind == "input_audio" and isinstance(d.get("input_audio"), dict):
            val = d["input_audio"]
            if isinstance(val.get("data"), str):
                data = _b64(val["data"])
                if data is not None:
                    fmt = str(val.get("format") or "").lower()
                    val["data"] = self.blob(data, _AUDIO_FORMATS.get(fmt), None, "openai.input_audio")
            done.add("input_audio")

        elif kind in ("file", "input_file"):
            val = d["file"] if isinstance(d.get("file"), dict) else d
            name = val.get("filename") if isinstance(val.get("filename"), str) else None
            fdata = val.get("file_data")
            if isinstance(fdata, str) and fdata:
                if fdata.startswith("data:"):
                    replaced = self.url(fdata, "file", name, f"openai.{kind}")
                else:
                    raw = _b64(fdata)
                    replaced = self.blob(raw, None, name, f"openai.{kind}") if raw is not None else None
                if replaced is not None:
                    val["file_data"] = replaced
            elif isinstance(val.get("file_url"), str):
                self.url(val["file_url"], "file", name, f"openai.{kind}")
            if val is not d:
                done.add("file")

        elif kind in ("image", "document", "audio", "video") and isinstance(d.get("source"), dict):
            src = d["source"]
            stype = src.get("type")
            name = d.get("title") if isinstance(d.get("title"), str) else None
            label = f"anthropic.{kind}"
            if stype == "base64" and isinstance(src.get("data"), str):
                data = _b64(src["data"])
                if data is not None:
                    src["data"] = self.blob(data, src.get("media_type"), name, label)
            elif stype == "url" and isinstance(src.get("url"), str):
                self.url(src["url"], "pdf" if kind == "document" else kind, name, label)
            elif stype == "text" and kind == "document" and isinstance(src.get("data"), str):
                # Документ простым текстом — тоже файл, который человек приложил.
                text = src["data"].encode("utf-8")
                src["data"] = self.blob(text, src.get("media_type") or "text/plain", name, label)
            done.add("source")

        images = d.get("images")
        if "images" not in done and isinstance(images, list):
            for i, value in enumerate(images):
                if not isinstance(value, str) or not value:
                    continue
                if value.startswith("data:"):
                    replaced = self.url(value, "image", None, "ollama.images")
                else:
                    raw = _b64(value)
                    replaced = self.blob(raw, None, None, "ollama.images") if raw is not None else None
                if replaced is not None:
                    images[i] = replaced
            done.add("images")

        for key, value in d.items():
            if key in done:
                continue
            if isinstance(value, str):
                replaced = self._generic(value)
                if replaced is not None:
                    d[key] = replaced
            elif isinstance(value, (dict, list)):
                self.walk(value, depth + 1)


def _prompt_index(messages: list[Any]) -> int | None:
    """Последнее сообщение человека — не результат инструмента."""
    for i in range(len(messages) - 1, -1, -1):
        m = messages[i]
        if isinstance(m, dict) and m.get("role") == "user" and not _is_tool_turn(m):
            return i
    return None


def _from_multipart(raw: bytes, content_type: str, media: MediaStore) -> Extracted:
    out = Extracted()
    try:
        head = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
        msg = BytesParser(policy=HTTP).parsebytes(head + raw)
    except (UnicodeEncodeError, ValueError):
        return out
    if not msg.is_multipart():
        return out
    walker = _Walker(media)
    walker.ctx = {"in_prompt": True}
    fields: dict[str, Any] = {}
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition") or "?"
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        key = name
        n = 2
        while key in fields:
            key = f"{name}#{n}"
            n += 1
        if filename is not None:
            declared = part.get_content_type() if part.get("content-type") else None
            fields[key] = walker.blob(payload, declared, filename, "multipart")
            continue
        try:
            fields[key] = payload.decode("utf-8")
        except UnicodeDecodeError:
            fields[key] = walker.blob(payload, None, None, "multipart")
    out.items = walker.items
    out.display = json.dumps(fields, ensure_ascii=False, indent=2)
    return out


_RAW_TYPES = ("image/", "audio/", "video/")


def extract_media(raw: bytes, content_type: str, media: MediaStore | None = None) -> Extracted:
    """Вынуть вложения из тела запроса.

    Параметры:
    - raw: полное тело запроса (пересылается дальше без изменений — здесь
      правится только копия для показа).
    - content_type: заголовок Content-Type запроса.

    Выходные данные: Extracted — список вложений, тело для показа и
    разобранный JSON.
    """
    media = media or store
    out = Extracted()
    if not raw:
        return out
    ctype = content_type or ""
    main = ctype.split(";")[0].strip().lower()

    if main == "multipart/form-data":
        return _from_multipart(raw, ctype, media)

    if main.startswith(_RAW_TYPES) or main in ("application/pdf", "application/octet-stream"):
        walker = _Walker(media)
        walker.ctx = {"in_prompt": True}
        out.display = walker.blob(raw, main, None, "тело запроса")
        out.items = walker.items
        return out

    try:
        body = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        return out
    out.body = body

    walker = _Walker(media)
    messages = body.get("messages") if isinstance(body, dict) else None
    if isinstance(messages, list):
        prompt = _prompt_index(messages)
        # С конца: если картинка есть и в реплике человека, и в истории,
        # карточка должна достаться реплике.
        for i in range(len(messages) - 1, -1, -1):
            m = messages[i]
            walker.ctx = {
                "message_index": i,
                "role": m.get("role") if isinstance(m, dict) else None,
                "in_prompt": True if i == prompt else None,
                "from_tool": True if _is_tool_turn(m) else None,
            }
            walker.walk(m)
        walker.ctx = {}
        walker.visit(body, 0, skip=frozenset({"messages"}))
        walker.items.sort(key=lambda it: it.get("message_index", -1))
    else:
        # Ollama /api/generate и прочие плоские тела: вложения в корне
        # относятся к самому запросу.
        walker.ctx = {"in_prompt": True}
        walker.walk(body)

    out.items = walker.items
    if walker.changed:
        out.display = json.dumps(body, ensure_ascii=False)
    return out
