import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, MousePointerClick } from "lucide-react";
import { useStore } from "../store";
import { useLocalSettings } from "../localSettings";
import type { LogEntry } from "../types";
import { apiUrl } from "../ws";
import { fmtBytes, fmtDur, statusColor } from "../lib/format";
import { JsonView } from "./JsonView";
import { Conversation, copyText } from "./Conversation";

/**
 * Панель деталей: три вкладки — Conversation, Raw SSE, Metrics (§5).
 * Внизу панели — подпись ветки-заглушки, см. localSettings.ts.
 */

type Tab = "conversation" | "raw" | "metrics";
const TABS: { key: Tab; label: string }[] = [
  { key: "conversation", label: "Conversation" },
  { key: "raw", label: "Raw SSE" },
  { key: "metrics", label: "Metrics" },
];

/* ─── Ленивые тела (бэкенд-контракт): компактная лента без тел, полная ──────
   запись — GET {base}/api/entries/{id}. Если эндпоинта ещё нет (404) —
   молча работаем как раньше. ─────────────────────────────────────────────── */

const fullCache = new Map<number, LogEntry>();

function useFullEntry(entry: LogEntry | undefined): LogEntry | undefined {
  const [fetched, setFetched] = useState<LogEntry | undefined>(undefined);
  const id = entry?.id;

  useEffect(() => {
    setFetched(undefined);
    if (id == null) return;
    setFetched(fullCache.get(id));
  }, [id]);

  useEffect(() => {
    if (!entry || id == null) return;
    // Тела на месте (или приватный ключ — их и не бывает) — ничего не тянем.
    const hasBodies = entry.request_body !== undefined || entry.response_body !== undefined;
    if (hasBodies || fullCache.has(id)) return;
    if (!entry.request_bytes && !entry.response_bytes) return;
    const bytes = (entry.request_bytes ?? 0) + (entry.response_bytes ?? 0);
    if (bytes <= 0) return;

    let dead = false;
    fetch(apiUrl(`/api/entries/${id}`))
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return (await r.json()) as LogEntry;
      })
      .then((full) => {
        if (dead || typeof full?.id !== "number") return;
        fullCache.set(id, full);
        setFetched(full);
      })
      .catch(() => {
        /* эндпоинта ещё нет или запись вытеснена — остаёмся на компактной */
      });
    return () => {
      dead = true;
    };
  }, [entry, id]);

  // Полная запись приоритетнее: тела свежее. live-обновления записи (byId)
  // остаются видимыми, потому что замещаем только отсутствующие тела.
  return useMemo(() => {
    if (!entry) return entry;
    if (entry.request_body !== undefined) return entry;
    if (fetched && fetched.id === entry.id) {
      return { ...entry, request_body: fetched.request_body, response_body: fetched.response_body };
    }
    return entry;
  }, [entry, fetched]);
}

/* ─── Кнопки: копировать / скачать JSON ──────────────────────────────────── */

const BTN =
  "flex h-7 items-center gap-1.5 rounded border border-border bg-bg-inset px-2 " +
  "text-[11px] font-medium text-muted transition hover:text-primary disabled:opacity-35 " +
  "disabled:hover:text-muted";

function CopyBtn({ text, icon = false }: { text: string; icon?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      disabled={!text}
      onClick={async () => {
        await copyText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      className={BTN + (icon ? " w-7 justify-center px-0" : "")}
      title={icon ? "Копировать" : undefined}
    >
      {done ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
      {!icon && (done ? "Скопировано" : "Копировать")}
    </button>
  );
}

function DownloadBtn({ text, name }: { text: string; name: string }) {
  return (
    <button
      type="button"
      disabled={!text}
      onClick={() => {
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        // Отпускаем ссылку не сразу: Firefox не успевает начать скачивание.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}
      className={BTN}
    >
      <Download size={12} /> Скачать JSON
    </button>
  );
}

/* ─── Raw SSE: текущее содержимое debug-вкладок, стили v2 ────────────────── */

function RawTab({ e, which }: { e: LogEntry; which: "req" | "resp" }) {
  const isReq = which === "req";
  const body = isReq ? e.request_body ?? "" : e.response_body ?? "";
  const bytes = isReq ? e.request_bytes : e.response_bytes;
  const truncated = isReq ? e.request_truncated : e.response_truncated;
  const ctype = isReq ? e.request_content_type : e.response_content_type;
  const stamp = new Date((e.ts ?? 0) * 1000).toISOString().replace(/[:.]/g, "-");
  const name = `${isReq ? "request" : "response"}-${e.id}-${stamp}.json`;
  // У приватного ключа тел нет — копировать и выгружать нечего.
  const privateBody = e.private ? "" : body;

  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      {e.private ? (
        <div className="py-8 text-center text-[12px] text-muted">Тело не сохранено</div>
      ) : (
        <>
          <JsonView text={body} />
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
            {ctype || "body"} · {fmtBytes(bytes)}
            {truncated && <span className="text-warn">Тело обрезано до лимита захвата</span>}
            <span className="ml-auto flex items-center gap-1.5">
              <CopyBtn text={privateBody} />
              <DownloadBtn text={privateBody} name={name} />
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/* ─── Metrics: таблица ключ/значение + метаданные соединения ─────────────── */

function Row({ k, v }: { k: string; v?: string | number | null }) {
  return (
    <div className="grid grid-cols-[minmax(140px,180px)_1fr] gap-3 border-b border-border-subtle py-1.5">
      <div className="font-sans text-[11px] leading-[1.4] text-muted">{k}</div>
      <div className="break-all font-mono text-[12px] leading-[1.4] tabular-nums text-primary">
        {v == null || v === "" ? "—" : String(v)}
      </div>
    </div>
  );
}

const METRIC_ROWS: [string, (m: NonNullable<LogEntry["metrics"]>, e: LogEntry) => string | number | null | undefined][] = [
  ["prompt_tokens", (m) => m.prompt_tokens],
  ["eval_tokens", (m) => m.eval_tokens],
  ["tokens_per_sec", (m) => m.tokens_per_sec],
  ["total_duration_ms", (m) => m.total_duration_ms],
  ["duration_ms", (_m, e) => e.duration_ms],
  ["ttfb_ms", (_m, e) => e.ttfb_ms],
  ["done_reason", (m) => m.done_reason],
  ["stream_events", (m) => m.stream_events],
  ["thinking_chars", (m) => m.thinking_chars],
  ["request_bytes", (_m, e) => e.request_bytes],
  ["response_bytes", (_m, e) => e.response_bytes],
  ["messages_count", (_m, e) => e.messages_count],
  ["tools_count", (_m, e) => e.tools_count],
  ["tool_results_count", (_m, e) => e.tool_results_count],
  ["system_chars", (_m, e) => e.system_chars],
];

function MetricsTab({ e }: { e: LogEntry }) {
  const m = e.metrics ?? {};
  const rows = METRIC_ROWS.map(([label, get]) => [label, get(m, e)] as const);
  const conn: [string, string | number | null | undefined][] = [
    ["client_ip", e.client_ip],
    ["key_id", e.key_id],
    ["user_agent", e.user_agent],
    ["path", e.path],
    ["query", e.query],
    ["content-types", [e.request_content_type, e.response_content_type].filter(Boolean).join(" / ") || null],
    ["identity_source", e.identity_source || null],
  ];
  const json = useMemo(() => JSON.stringify(m, null, 2), [m]);
  const hasAny = rows.some(([, v]) => v != null) || Object.keys(m).length > 0;

  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      <div>
        <div className="mb-1 flex items-center">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-faint">Метрики</span>
          <span className="ml-auto">
            <CopyBtn text={json} />
          </span>
        </div>
        {hasAny ? (
          rows.map(([k, v]) => <Row key={k} k={k} v={v} />)
        ) : (
          <div className="py-4 text-[12px] text-muted">Метрик нет</div>
        )}
      </div>
      <div>
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-faint">Соединение</div>
        {conn.map(([k, v]) => (
          <Row key={k} k={k} v={v} />
        ))}
      </div>
    </div>
  );
}

/* ─── Панель ─────────────────────────────────────────────────────────────── */

export function DetailPanel() {
  const id = useStore((s) => s.selectedId);
  const e = useStore((s) => (id != null ? s.byId.get(id) : undefined));
  const entries = useStore((s) => s.entries);
  const select = useStore((s) => s.select);
  const detailTab = useLocalSettings((s) => s.detailTab);
  const setDetailTab = useLocalSettings((s) => s.setDetailTab);
  const [rawSeg, setRawSeg] = useState<"req" | "resp">("resp");

  // Полные тела приходят отдельным запросом, когда лента компактная.
  const entry = useFullEntry(e);

  const tab: Tab = TABS.some((t) => t.key === detailTab) ? (detailTab as Tab) : "conversation";

  // Все обращения к модели этого хода: у шагов цикла общий turn_key, порядок
  // по turn_seq, если бэкенд его уже отдаёт, иначе по id (порядку поступления).
  const steps = useMemo(() => {
    if (!entry?.turn_key) return entry ? [entry] : [];
    return entries
      .filter((x) => x.turn_key === entry.turn_key)
      .sort((a, b) => {
        const sa = (a as { turn_seq?: number }).turn_seq;
        const sb = (b as { turn_seq?: number }).turn_seq;
        if (sa != null && sb != null && sa !== sb) return sa - sb;
        return a.id - b.id;
      });
  }, [entries, entry]);

  const scrollRef = useMemo(() => ({ current: null as HTMLDivElement | null }), []);

  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-md border border-border bg-bg-raised">
      {!entry ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <MousePointerClick size={28} className="text-faint" />
          <div className="text-[12px] text-muted">Выберите запрос в ленте</div>
          <div className="font-mono text-[11px] text-faint">↑↓ — навигация, Enter — открыть</div>
        </div>
      ) : (
        <>
          {/* Шапка: цвет статуса + method path + справа status · duration */}
          <div className="flex min-h-11 items-center gap-2.5 border-b border-border px-4">
            <span
              className="h-2 w-2 shrink-0 rounded-[2px]"
              style={{
                background:
                  entry.in_flight && entry.status == null ? "#38bdf8" : statusColor(entry.status),
                opacity: entry.in_flight && entry.status == null ? undefined : 1,
              }}
              title={entry.in_flight && entry.status == null ? "в полёте" : `HTTP ${entry.status ?? "—"}`}
            />
            <span className="min-w-0 truncate font-mono text-[13px] text-primary" title={`${entry.method} ${entry.path}`}>
              {entry.method} {entry.path}
            </span>
            <span className="ml-auto shrink-0 font-mono text-[12px] tabular-nums" style={{ color: statusColor(entry.status) }}>
              {entry.in_flight && entry.status == null ? "···" : (entry.status ?? "—")}
              <span className="text-faint"> · {fmtDur(entry.duration_ms)}</span>
            </span>
          </div>

          {/* Вкладки: активная — text-primary + 2px accent-подчёркивание */}
          <div className="flex items-center gap-4 border-b border-border px-4">
            {TABS.map((t) => {
              const active = t.key === tab;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setDetailTab(t.key)}
                  className={
                    "relative py-2 text-[12px] transition-colors " +
                    (active ? "font-medium text-primary" : "text-muted hover:text-secondary")
                  }
                >
                  {t.label}
                  {active && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" />}
                </button>
              );
            })}

            {/* Сегменты Запрос/Ответ в шапке вкладки Raw SSE */}
            {tab === "raw" && (
              <span className="ml-auto flex items-center gap-0.5">
                {(["req", "resp"] as const).map((w) => {
                  const label = w === "req" ? "Запрос" : "Ответ";
                  const active = rawSeg === w;
                  return (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setRawSeg(w)}
                      className={
                        "h-6 rounded px-2 font-mono text-[11px] transition " +
                        (active ? "bg-bg-overlay text-primary" : "text-muted hover:text-secondary")
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </span>
            )}
          </div>

          <div ref={(el) => { scrollRef.current = el; }} className="min-h-0 flex-1 overflow-y-auto">
            {tab === "conversation" && (
              <Conversation e={entry} steps={steps} onPick={select} scrollRef={scrollRef} />
            )}
            {tab === "raw" && <RawTab e={entry} which={rawSeg} />}
            {tab === "metrics" && <MetricsTab e={entry} />}
          </div>
        </>
      )}
    </section>
  );
}
