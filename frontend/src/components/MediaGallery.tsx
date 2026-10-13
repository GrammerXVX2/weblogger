import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File as FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { MediaItem, MediaKind } from "../types";
import { fmtBytes } from "../lib/format";
import { apiUrl } from "../ws";

/** Сколько текста подтягивать в предпросмотр; дальше — скачивание. */
const TEXT_PREVIEW_BYTES = 512 * 1024;

export function mediaKey(m: MediaItem): string {
  return m.id ?? m.url ?? `${m.source}:${m.size ?? 0}:${m.name ?? ""}`;
}

/** Уникальные вложения: одна картинка в истории разговора встречается многократно. */
export function uniqueMedia(list?: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const m of list ?? []) {
    const k = mediaKey(m);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  return out;
}

export function mediaSrc(m: MediaItem, download = false): string | undefined {
  if (!m.id) return m.url;
  const q = new URLSearchParams();
  if (download) q.set("download", "1");
  if (m.name) q.set("name", m.name);
  const qs = q.toString();
  return apiUrl(`/api/media/${m.id}`) + (qs ? `?${qs}` : "");
}

const KINDS: Record<MediaKind, { label: string; Icon: LucideIcon }> = {
  image: { label: "Изображение", Icon: ImageIcon },
  audio: { label: "Аудио", Icon: Music },
  video: { label: "Видео", Icon: Film },
  pdf: { label: "PDF", Icon: FileText },
  text: { label: "Текст", Icon: FileText },
  file: { label: "Файл", Icon: FileIcon },
};

const LINK =
  "flex shrink-0 items-center gap-1 rounded-md border border-white/[0.06] bg-ink-950/60 px-2 py-1 " +
  "text-[10px] font-semibold text-white/55 transition hover:text-white";

type Broken = "" | "missing" | "format" | "remote";

function Badge({ children, accent, title }: { children: ReactNode; accent?: boolean; title?: string }) {
  return (
    <span
      title={title}
      className={
        "rounded-md border px-1.5 py-px text-[10px] font-semibold " +
        (accent
          ? "border-accent/30 bg-accent/[0.14] text-accent-glow"
          : "border-white/10 bg-white/[0.05] text-white/55")
      }
    >
      {children}
    </span>
  );
}

function Unavailable({ m, why }: { m: MediaItem; why: Broken }) {
  let text: string;
  if (m.reason) text = `Файл не сохранён: ${m.reason}.`;
  else if (why === "format")
    text = `Браузер не умеет показывать ${m.mime ?? "этот формат"} — файл цел, его можно скачать.`;
  else if (why === "remote" || m.remote)
    text = "Внешняя ссылка не открылась: ресурс недоступен из браузера или требует авторизации.";
  else text = "Файла уже нет: вытеснен более свежими вложениями или логгер перезапускался.";
  return (
    <div className="flex items-start gap-2 rounded-lg border border-warn/25 bg-warn/[0.07] px-3 py-2.5 text-[11.5px] leading-relaxed text-warn/90">
      <AlertTriangle size={13} className="mt-px shrink-0" />
      {text}
    </div>
  );
}

function Toggle({ open, onClick, label }: { open: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-ink-950/60 px-2.5 py-1.5 text-[11px] font-semibold text-white/60 transition hover:text-white"
    >
      {open ? <EyeOff size={12} /> : <Eye size={12} />}
      {open ? "Скрыть" : label}
    </button>
  );
}

function TextPreview({ src, size }: { src: string; size?: number }) {
  const [state, setState] = useState<{ text?: string; error?: string }>({});
  useEffect(() => {
    const ctl = new AbortController();
    setState({});
    fetch(src, { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` }, signal: ctl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? "файла уже нет в хранилище" : `HTTP ${r.status}`);
        setState({ text: await r.text() });
      })
      .catch((err: unknown) => {
        if (!ctl.signal.aborted) setState({ error: err instanceof Error ? err.message : String(err) });
      });
    return () => ctl.abort();
  }, [src]);

  if (state.error) return <div className="mt-2 text-[11.5px] text-warn">Не удалось загрузить: {state.error}</div>;
  if (state.text == null) return <div className="mt-2 text-[11.5px] text-white/35">Загрузка…</div>;
  return (
    <>
      <pre className="mt-2 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/[0.06] bg-ink-950 p-3 font-mono text-[12px] leading-relaxed text-white/85">
        {state.text}
      </pre>
      {size != null && size > TEXT_PREVIEW_BYTES && (
        <div className="mt-1.5 text-[11px] text-white/35">
          Показаны первые {fmtBytes(TEXT_PREVIEW_BYTES)} из {fmtBytes(size)} — целиком файл можно скачать.
        </div>
      )}
    </>
  );
}

function MediaCard({ m, onZoom }: { m: MediaItem; onZoom?: () => void }) {
  const [broken, setBroken] = useState<Broken>("");
  const [open, setOpen] = useState(false);
  const src = mediaSrc(m);
  const info = KINDS[m.kind] ?? KINDS.file;
  const label = m.name || m.mime || info.label;
  const available = !!src && (m.stored || !!m.remote);
  const wide = m.kind === "video" || (open && (m.kind === "pdf" || m.kind === "text"));

  // Ошибка загрузки бывает по двум причинам: файла нет (вытеснен) или браузер
  // не знает формат (HEIC, TIFF, редкий кодек). Сообщения у них разные, и
  // различить их можно только спросив сервер.
  const onError = () => {
    if (m.remote || !src) {
      setBroken("remote");
      return;
    }
    fetch(src, { method: "HEAD" })
      .then((r) => setBroken(r.ok ? "format" : "missing"))
      .catch(() => setBroken("missing"));
  };

  let body: ReactNode;
  if (!available || broken) {
    body = <Unavailable m={m} why={broken} />;
  } else if (m.kind === "image") {
    body = (
      <button
        type="button"
        onClick={onZoom}
        title="Открыть крупно"
        className="bg-checker block w-full cursor-zoom-in overflow-hidden rounded-lg"
      >
        <img
          src={src}
          alt={label}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={onError}
          className="mx-auto max-h-64 object-contain"
        />
      </button>
    );
  } else if (m.kind === "audio") {
    body = <audio controls preload="metadata" src={src} onError={onError} className="w-full" />;
  } else if (m.kind === "video") {
    body = (
      <video
        controls
        preload="metadata"
        src={src}
        onError={onError}
        className="max-h-[60vh] w-full rounded-lg bg-black"
      />
    );
  } else if (m.kind === "pdf") {
    body = (
      <>
        <Toggle open={open} onClick={() => setOpen(!open)} label="Показать документ" />
        {open && (
          <iframe
            src={src}
            title={label}
            className="mt-2 h-[72vh] w-full rounded-lg border border-white/[0.06] bg-white"
          />
        )}
      </>
    );
  } else if (m.kind === "text") {
    body = (
      <>
        <Toggle open={open} onClick={() => setOpen(!open)} label="Показать текст" />
        {open && src && <TextPreview src={src} size={m.size} />}
      </>
    );
  } else {
    body = (
      <div className="text-[11.5px] leading-relaxed text-white/40">
        Браузер не показывает {m.mime ?? "этот тип файла"} — его можно скачать.
      </div>
    );
  }

  const repeats = m.repeats ?? 1;
  return (
    <div
      className={
        "flex min-w-0 flex-col overflow-hidden rounded-xl border border-white/[0.07] bg-ink-950/60 " +
        (wide ? "col-span-full" : "")
      }
    >
      <div className="flex items-center gap-2 border-b border-white/[0.05] px-3 py-2">
        <info.Icon size={14} className="shrink-0 text-white/45" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-white/80" title={`${label} · ${m.source}`}>
          {label}
        </span>
        {m.size != null && <span className="shrink-0 font-mono text-[10px] text-white/35">{fmtBytes(m.size)}</span>}
        {available && (
          <a href={src} target="_blank" rel="noreferrer noopener" className={LINK} title="Открыть в новой вкладке">
            <ExternalLink size={11} />
          </a>
        )}
        {m.id && m.stored && (
          <a href={mediaSrc(m, true)} download={m.name ?? ""} className={LINK} title="Скачать">
            <Download size={11} />
          </a>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5 px-3 pt-2 empty:hidden">
        {m.in_prompt && <Badge accent>в запросе человека</Badge>}
        {m.from_tool && <Badge title="Пришло результатом вызова инструмента">из инструмента</Badge>}
        {!m.in_prompt && !m.from_tool && m.message_index != null && (
          <Badge title="Из более раннего сообщения разговора">
            история · #{m.message_index + 1}
            {m.role ? ` · ${m.role}` : ""}
          </Badge>
        )}
        {repeats > 1 && <Badge title="Одно и то же вложение встретилось в запросе несколько раз">×{repeats}</Badge>}
        {m.remote && <Badge title="Клиент прислал ссылку, а не сам файл — логгер его не хранит">внешняя ссылка</Badge>}
      </div>
      <div className="p-3">{body}</div>
    </div>
  );
}

function Lightbox({
  items,
  index,
  onClose,
  onIndex,
}: {
  items: MediaItem[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
}) {
  const count = items.length;
  const m = items[index];

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
      else if (count > 1 && ev.key === "ArrowRight") onIndex((index + 1) % count);
      else if (count > 1 && ev.key === "ArrowLeft") onIndex((index - 1 + count) % count);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, count, onClose, onIndex]);

  if (!m) return null;
  const nav =
    "absolute top-1/2 -translate-y-1/2 rounded-full border border-white/10 bg-black/50 p-2.5 " +
    "text-white/70 transition hover:bg-black/70 hover:text-white";
  const step = (delta: number) => (ev: { stopPropagation: () => void }) => {
    ev.stopPropagation();
    onIndex((index + delta + count) % count);
  };

  // Портал: панель деталей анимируется transform-ом, и fixed внутри неё
  // позиционировался бы относительно панели, а не окна.
  return createPortal(
    <div role="dialog" aria-modal="true" onClick={onClose} className="fixed inset-0 z-[100] flex flex-col bg-black/90 backdrop-blur-sm">
      <div className="flex items-center gap-3 px-5 py-3 text-[12px] text-white/70" onClick={(ev) => ev.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate font-semibold">{m.name || m.mime}</span>
        {m.size != null && <span className="font-mono text-white/40">{fmtBytes(m.size)}</span>}
        {count > 1 && (
          <span className="font-mono text-white/40">
            {index + 1} / {count}
          </span>
        )}
        {m.id && (
          <a href={mediaSrc(m, true)} download={m.name ?? ""} className={LINK}>
            <Download size={12} /> Скачать
          </a>
        )}
        <button type="button" onClick={onClose} className={LINK} title="Закрыть (Esc)">
          <X size={12} />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
        <img
          src={mediaSrc(m)}
          alt={m.name ?? ""}
          referrerPolicy="no-referrer"
          onClick={(ev) => ev.stopPropagation()}
          className="max-h-full max-w-full object-contain"
        />
        {count > 1 && (
          <>
            <button type="button" className={nav + " left-4"} onClick={step(-1)} title="Предыдущее (←)">
              <ChevronLeft size={20} />
            </button>
            <button type="button" className={nav + " right-4"} onClick={step(1)} title="Следующее (→)">
              <ChevronRight size={20} />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-white/35">
        {title} · {count}
      </div>
      {children}
    </div>
  );
}

/** Вложения запроса: картинки открываются крупно, аудио и видео играют на месте. */
export function MediaGallery({ items, compact = false }: { items: MediaItem[]; compact?: boolean }) {
  const list = useMemo(() => uniqueMedia(items), [items]);
  const zoomable = useMemo(
    () => list.filter((m) => m.kind === "image" && (m.stored || m.remote) && !!mediaSrc(m)),
    [list],
  );
  const [zoom, setZoom] = useState<number | null>(null);

  if (list.length === 0) return <div className="text-[12px] text-white/35">Вложений нет</div>;

  const grid = (arr: MediaItem[]) => (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
      {arr.map((m) => {
        const zi = zoomable.indexOf(m);
        return <MediaCard key={mediaKey(m)} m={m} onZoom={zi >= 0 ? () => setZoom(zi) : undefined} />;
      })}
    </div>
  );
  const fresh = list.filter((m) => m.in_prompt);
  const earlier = list.filter((m) => !m.in_prompt);

  return (
    <div className="flex flex-col gap-4">
      {compact ? (
        grid(list)
      ) : (
        <>
          {fresh.length > 0 && (
            <Section title="Прислано в этом запросе" count={fresh.length}>
              {grid(fresh)}
            </Section>
          )}
          {earlier.length > 0 && (
            <Section title={fresh.length ? "Из истории разговора и инструментов" : "Из тела запроса"} count={earlier.length}>
              {grid(earlier)}
            </Section>
          )}
        </>
      )}
      {zoom != null && <Lightbox items={zoomable} index={zoom} onClose={() => setZoom(null)} onIndex={setZoom} />}
    </div>
  );
}
