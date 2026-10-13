import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MousePointerClick, Copy, Check, Download, AlertTriangle, Paperclip } from "lucide-react";
import { useStore } from "../store";
import type { LogEntry } from "../types";
import { fmtBytes, fmtDur, fmtTime, methodColor, statusColor } from "../lib/format";
import { JsonView } from "./JsonView";
import { MediaGallery, uniqueMedia } from "./MediaGallery";

type Tab = "overview" | "request" | "media" | "response" | "metrics" | "steps";
const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "Обзор" },
  { key: "request", label: "Запрос" },
  { key: "response", label: "Ответ" },
  { key: "metrics", label: "Метрики" },
];

/** Что выгружать/копировать на текущей вкладке. */
function payloadFor(e: LogEntry, tab: Tab, onlyPrompt: boolean): { text: string; name: string } {
  const stamp = new Date((e.ts ?? 0) * 1000).toISOString().replace(/[:.]/g, "-");
  // У приватного ключа содержимого нет — копировать и выгружать нечего.
  if (e.private && (tab === "request" || tab === "response")) {
    return { text: "", name: "" };
  }
  if (tab === "request") {
    const text = onlyPrompt ? e.user_prompt ?? "" : e.request_body ?? "";
    return { text, name: `request-${e.id}-${stamp}.json` };
  }
  if (tab === "media") {
    return { text: JSON.stringify(uniqueMedia(e.media), null, 2), name: `media-${e.id}-${stamp}.json` };
  }
  if (tab === "response") {
    return { text: e.response_body ?? "", name: `response-${e.id}-${stamp}.json` };
  }
  if (tab === "metrics") {
    return { text: JSON.stringify(e.metrics ?? {}, null, 2), name: `metrics-${e.id}.json` };
  }
  // Обзор и список: вся запись целиком — по ней восстанавливается контекст.
  return { text: JSON.stringify(e, null, 2), name: `entry-${e.id}-${stamp}.json` };
}

function KV({ k, v }: { k: string; v?: string | number | null }) {
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-white/30">{k}</div>
      <div className="mt-0.5 break-all font-mono text-[13px] text-white/85">
        {v == null || v === "" ? "—" : String(v)}
      </div>
    </div>
  );
}

function MCard({ k, v, u }: { k: string; v?: number | string | null; u?: string }) {
  return (
    <div className="glass-soft p-3.5">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-white/30">{k}</div>
      <div className="mt-1.5 font-mono text-[22px] font-bold tabular-nums">
        {v == null ? "—" : v}
        {u && <span className="ml-0.5 text-xs font-medium text-white/40">{u}</span>}
      </div>
    </div>
  );
}

const BTN =
  "flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-ink-950/60 px-2.5 py-1.5 " +
  "text-[11px] font-semibold text-white/55 transition hover:text-white disabled:opacity-35 " +
  "disabled:hover:text-white/55";

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      disabled={!text}
      onClick={async () => {
        // clipboard доступен только на https и localhost; на http-адресе
        // сервиса его нет, поэтому нужен запасной путь через textarea.
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
          }
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        } catch {
          /* молча: копирование — удобство, не повод ронять панель */
        }
      }}
      className={BTN}
    >
      {done ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
      {done ? "Скопировано" : "Копировать"}
    </button>
  );
}

function DownloadBtn({ text, name }: { text: string; name: string }) {
  return (
    <button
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

/** Кнопки действий текущей вкладки. */
function TabActions({ e, tab, onlyPrompt }: { e: LogEntry; tab: Tab; onlyPrompt: boolean }) {
  const { text, name } = payloadFor(e, tab, onlyPrompt);
  return (
    <div className="ml-auto flex items-center gap-1.5">
      <CopyBtn text={text} />
      <DownloadBtn text={text} name={name} />
    </div>
  );
}

function Body({
  e,
  tab,
  onlyPrompt,
  setOnlyPrompt,
  steps,
  onPick,
  goMedia,
}: {
  e: LogEntry;
  tab: Tab;
  onlyPrompt: boolean;
  setOnlyPrompt: (v: boolean) => void;
  steps: LogEntry[];
  onPick: (id: number) => void;
  goMedia: () => void;
}) {
  const m = e.metrics ?? {};
  if (e.private && (tab === "request" || tab === "response")) {
    return (
      <div className="px-4 py-8 text-center">
        <div className="mx-auto max-w-md rounded-xl border border-white/[0.07] bg-ink-950/60 px-5 py-6">
          <div className="text-[13px] font-semibold text-white/80">Содержимое скрыто</div>
          <div className="mt-2 text-[12px] leading-relaxed text-white/45">
            У ключа включён приватный лог: тело запроса и ответ не сохраняются вовсе,
            поэтому показать нечего. Остаются имя, модель, токены, длительность и статус —
            вкладки «Обзор» и «Метрики» работают как обычно.
          </div>
        </div>
      </div>
    );
  }
  if (tab === "media") {
    const list = uniqueMedia(e.media);
    return (
      <div className="px-4 py-4">
        <div className="mb-3 flex items-center gap-2 text-[11px] text-white/35">
          Вложений: {list.length}
          <TabActions e={e} tab={tab} onlyPrompt={onlyPrompt} />
        </div>
        <MediaGallery items={list} />
      </div>
    );
  }
  if (tab === "steps") {
    return (
      <div className="px-4 py-4">
        <div className="mb-2 flex items-center gap-2 text-[11px] text-white/35">
          Обращений к модели в этом ходе: {steps.length}
          <TabActions e={e} tab={tab} onlyPrompt={onlyPrompt} />
        </div>
        <div className="flex flex-col gap-1.5">
          {steps.map((s, i) => {
            const sm = s.metrics ?? {};
            const active = s.id === e.id;
            return (
              <button
                key={s.id}
                onClick={() => onPick(s.id)}
                className={
                  "rounded-xl border px-3 py-2.5 text-left transition " +
                  (active
                    ? "border-accent/40 bg-accent/[0.12]"
                    : "border-white/[0.07] bg-ink-950/50 hover:bg-white/[0.04]")
                }
              >
                <div className="flex items-center gap-2 text-[11px] text-white/40">
                  <span className="font-mono font-bold text-white/70">#{i + 1}</span>
                  <span>{fmtTime(s.ts)}</span>
                  <span style={{ color: statusColor(s.status) }}>{s.status ?? "—"}</span>
                  <span>{fmtDur(s.duration_ms)}</span>
                  <span className="ml-auto font-mono">
                    {sm.prompt_tokens ?? "—"} → {sm.eval_tokens ?? "—"} tok
                  </span>
                </div>
                <div className="mt-1 truncate text-[12px] text-white/75">
                  {s.is_tool_step ? (
                    <span className="text-white/45">шаг цикла инструментов</span>
                  ) : (
                    s.user_prompt || s.path
                  )}
                </div>
                {sm.assembled_text && (
                  <div className="mt-0.5 truncate text-[11px] text-white/35">
                    {sm.assembled_text}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  if (tab === "overview") {
    return (
      <div className="px-4 py-4">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-5 gap-y-3">
          <KV k="Время" v={fmtTime(e.ts)} />
          <KV
            k="Кто"
            v={
              e.user_name
                ? e.identity_source === "ip"
                  ? `${e.user_name} (по адресу)`
                  : e.user_name
                : null
            }
          />
          <KV k="Ключ" v={e.key_id} />
          <KV k="Client IP" v={e.client_ip} />
          <KV k="Port" v={e.client_port} />
          <KV k="X-Forwarded-For" v={e.forwarded_for} />
          <KV k="Метод" v={e.method} />
          <KV k="Путь" v={e.path} />
          <KV k="Query" v={e.query} />
          <KV k="Модель" v={e.model} />
          <KV k="Статус" v={e.status} />
          <KV k="Задержка" v={fmtDur(e.duration_ms)} />
          <KV k="TTFB" v={fmtDur(e.ttfb_ms)} />
          <KV k="Размер запроса" v={fmtBytes(e.request_bytes)} />
          <KV k="Размер ответа" v={fmtBytes(e.response_bytes)} />
          <KV k="Content-Type" v={e.response_content_type} />
          <KV k="User-Agent" v={e.user_agent} />
        </div>
        {e.error && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-err/30 bg-err/[0.08] px-3 py-2.5 text-[12px] text-err/90">
            <AlertTriangle size={14} className="mt-px shrink-0" /> {e.error}
          </div>
        )}
      </div>
    );
  }
  if (tab === "request") {
    const allMedia = uniqueMedia(e.media);
    const promptMedia = allMedia.filter((m) => m.in_prompt);
    // Человек мог прислать одну картинку без текста — это тоже его запрос.
    const canPrompt = !!e.user_prompt || promptMedia.length > 0;
    const showPrompt = onlyPrompt && canPrompt;
    return (
      <div className="px-4 py-4">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-white/35">
          {e.request_content_type || "body"} · {fmtBytes(e.request_bytes)}
          {canPrompt && (
            <button
              onClick={() => setOnlyPrompt(!onlyPrompt)}
              className={
                "flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition " +
                (showPrompt
                  ? "border-accent/40 bg-accent/[0.16] text-accent-glow"
                  : "border-white/[0.06] bg-ink-950/60 text-white/55 hover:text-white")
              }
              title="Показать только реплику человека, без системного промпта, инструментов и истории"
            >
              только запрос
            </button>
          )}
          <TabActions e={e} tab={tab} onlyPrompt={showPrompt} />
        </div>
        {showPrompt ? (
          <>
            {e.user_prompt && (
              <pre className="m-0 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-white/[0.07] bg-ink-950 p-4 font-mono text-[12.5px] leading-relaxed text-white/85">
                {e.user_prompt}
              </pre>
            )}
            {promptMedia.length > 0 && (
              <div className={e.user_prompt ? "mt-3" : ""}>
                <MediaGallery items={promptMedia} compact />
              </div>
            )}
          </>
        ) : (
          <>
            {allMedia.length > 0 && (
              <button
                onClick={goMedia}
                className="mb-2 flex items-center gap-1.5 rounded-lg border border-accent/30 bg-accent/[0.1] px-2.5 py-1.5 text-[11px] font-semibold text-accent-glow transition hover:bg-accent/[0.18]"
              >
                <Paperclip size={12} /> Вложения вынесены из тела — открыть ({allMedia.length})
              </button>
            )}
            <JsonView text={e.request_body ?? ""} />
          </>
        )}
        {!showPrompt && e.request_truncated && (
          <div className="mt-2 text-[11px] text-warn">⚠ Тело обрезано до лимита захвата</div>
        )}
      </div>
    );
  }
  if (tab === "response") {
    return (
      <div className="px-4 py-4">
        <div className="mb-2 flex items-center gap-2 text-[11px] text-white/35">
          {e.response_content_type || "body"} · {fmtBytes(e.response_bytes)}
          <TabActions e={e} tab={tab} onlyPrompt={onlyPrompt} />
        </div>
        <JsonView text={e.response_body ?? ""} />
        {m.assembled_text && (
          <>
            <div className="mb-2 mt-4 text-[11px] text-white/35">Собранный текст (stream)</div>
            <pre className="m-0 max-h-[30vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-white/[0.07] bg-ink-950 p-4 font-mono text-[12.5px] leading-relaxed text-white/85">
              {m.assembled_text}
            </pre>
          </>
        )}
        {e.response_truncated && (
          <div className="mt-2 text-[11px] text-warn">⚠ Тело обрезано до лимита захвата</div>
        )}
      </div>
    );
  }
  return (
    <div className="px-4 py-4">
      <div className="mb-3 flex items-center text-[11px] text-white/35">
        <TabActions e={e} tab={tab} onlyPrompt={onlyPrompt} />
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
        <MCard k="Prompt токены" v={m.prompt_tokens} />
        <MCard k="Eval токены" v={m.eval_tokens} />
        <MCard k="Throughput" v={m.tokens_per_sec} u="tok/s" />
        <MCard k="Total duration" v={m.total_duration_ms} u="ms" />
        <MCard k="Задержка" v={e.duration_ms} u="ms" />
        <MCard k="TTFB" v={e.ttfb_ms} u="ms" />
        <MCard k="Finish" v={m.done_reason ?? "—"} />
        <MCard k="Событий stream" v={m.stream_events} />
        <MCard k="Размышления" v={m.thinking_chars} u="симв." />
      </div>
    </div>
  );
}

export function DetailPanel() {
  const id = useStore((s) => s.selectedId);
  const e = useStore((s) => (id != null ? s.byId.get(id) : undefined));
  const entries = useStore((s) => s.entries);
  const select = useStore((s) => s.select);
  const [tab, setTab] = useState<Tab>("overview");
  // Полное тело по умолчанию: переключатель — для случая, когда нужна только
  // реплика человека.
  const [onlyPrompt, setOnlyPrompt] = useState(false);

  // Все обращения к модели этого хода: у шагов цикла общий turn_key.
  const steps = useMemo(() => {
    if (!e?.turn_key) return e ? [e] : [];
    return entries
      .filter((x) => x.turn_key === e.turn_key)
      .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  }, [entries, e]);

  const mediaCount = useMemo(() => uniqueMedia(e?.media).length, [e?.media]);

  const tabs = useMemo(() => {
    const list = [...TABS];
    if (mediaCount > 0) list.splice(2, 0, { key: "media", label: `Вложения · ${mediaCount}` });
    if (steps.length > 1) list.push({ key: "steps", label: `Список · ${steps.length}` });
    return list;
  }, [steps.length, mediaCount]);
  // У другой записи выбранной вкладки может не быть (нет вложений, один шаг) —
  // тогда обзор, а не пустая панель.
  const active: Tab = tabs.some((t) => t.key === tab) ? tab : "overview";

  return (
    <section className="glass flex min-h-0 flex-col overflow-hidden">
      <div className="border-b border-white/[0.07] px-4 py-3 text-xs font-semibold text-white/55">
        Детали запроса
      </div>
      {!e ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-sm text-white/35">
          <MousePointerClick size={32} className="opacity-40" />
          <div className="whitespace-pre-line">Выберите запрос{"\n"}в потоке слева</div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="px-4 py-4">
            <div className="flex flex-wrap items-center gap-2.5 font-mono text-[15px] font-bold">
              <span
                className="rounded-md px-2 py-0.5 text-xs"
                style={{
                  color: methodColor(e.method),
                  background: methodColor(e.method) + "22",
                  border: `1px solid ${methodColor(e.method)}55`,
                }}
              >
                {e.method}
              </span>
              <span className="min-w-0 break-all">{e.path}</span>
              <span
                className="ml-auto rounded-md px-2 py-0.5 text-xs"
                style={{
                  color: statusColor(e.status),
                  background: statusColor(e.status) + "22",
                  border: `1px solid ${statusColor(e.status)}55`,
                }}
              >
                {e.status ?? "—"} · {fmtDur(e.duration_ms)}
              </span>
            </div>
          </div>

          <div className="flex gap-1.5 border-b border-white/[0.07] px-4">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={
                  "relative -mb-px rounded-t-lg px-3 py-2 text-xs font-semibold transition " +
                  (active === t.key
                    ? "border border-b-0 border-white/[0.07] bg-ink-850 text-white"
                    : "text-white/40 hover:text-white/70")
                }
              >
                {t.label}
              </button>
            ))}
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={active + ":" + e.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              <Body
                e={e}
                tab={active}
                onlyPrompt={onlyPrompt}
                setOnlyPrompt={setOnlyPrompt}
                steps={steps}
                onPick={select}
                goMedia={() => setTab("media")}
              />
            </motion.div>
          </AnimatePresence>
        </div>
      )}
    </section>
  );
}
