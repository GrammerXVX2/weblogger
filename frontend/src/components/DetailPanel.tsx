import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MousePointerClick, Copy, Check, AlertTriangle } from "lucide-react";
import { useStore } from "../store";
import type { LogEntry } from "../types";
import { fmtBytes, fmtDur, fmtTime, methodColor, statusColor } from "../lib/format";
import { JsonView } from "./JsonView";

type Tab = "overview" | "request" | "response" | "metrics";
const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "Обзор" },
  { key: "request", label: "Запрос" },
  { key: "response", label: "Ответ" },
  { key: "metrics", label: "Метрики" },
];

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

function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      className="ml-auto flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-ink-950/60 px-2.5 py-1.5 text-[11px] font-semibold text-white/55 transition hover:text-white"
    >
      {done ? <Check size={12} className="text-ok" /> : <Copy size={12} />}
      {done ? "Скопировано" : "Копировать"}
    </button>
  );
}

function Body({ e, tab }: { e: LogEntry; tab: Tab }) {
  const m = e.metrics ?? {};
  if (tab === "overview") {
    return (
      <div className="px-4 py-4">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-5 gap-y-3">
          <KV k="Время" v={fmtTime(e.ts)} />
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
    return (
      <div className="px-4 py-4">
        <div className="mb-2 flex items-center gap-2 text-[11px] text-white/35">
          {e.request_content_type || "body"} · {fmtBytes(e.request_bytes)}
          <CopyBtn text={e.request_body ?? ""} />
        </div>
        <JsonView text={e.request_body ?? ""} />
        {e.request_truncated && (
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
          <CopyBtn text={e.response_body ?? ""} />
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
      <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
        <MCard k="Prompt токены" v={m.prompt_tokens} />
        <MCard k="Eval токены" v={m.eval_tokens} />
        <MCard k="Throughput" v={m.tokens_per_sec} u="tok/s" />
        <MCard k="Total duration" v={m.total_duration_ms} u="ms" />
        <MCard k="Задержка" v={e.duration_ms} u="ms" />
        <MCard k="TTFB" v={e.ttfb_ms} u="ms" />
        <MCard k="Finish" v={m.done_reason ?? "—"} />
      </div>
    </div>
  );
}

export function DetailPanel() {
  const id = useStore((s) => s.selectedId);
  const e = useStore((s) => (id != null ? s.byId.get(id) : undefined));
  const [tab, setTab] = useState<Tab>("overview");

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
            {TABS.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={
                  "relative -mb-px rounded-t-lg px-3 py-2 text-xs font-semibold transition " +
                  (tab === t.key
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
              key={tab + ":" + e.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              <Body e={e} tab={tab} />
            </motion.div>
          </AnimatePresence>
        </div>
      )}
    </section>
  );
}
