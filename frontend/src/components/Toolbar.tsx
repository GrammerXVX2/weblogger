import { useEffect, useRef, useState } from "react";
import { Search, Pause, Play, Trash2, Timer } from "lucide-react";
import clsx from "clsx";
import { useStore } from "../store";
import { apiUrl } from "../ws";
import type { StatusFilter } from "../types";

const FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "2", label: "2xx" },
  { key: "4", label: "4xx" },
  { key: "5", label: "5xx" },
];

export function Toolbar({ sendConfig }: { sendConfig: (ms: number) => void }) {
  const { filter, setFilter, query, setQuery, paused, togglePause, clearLocal, config } = useStore();
  const [throttle, setThrottle] = useState(400);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounce = useRef<number | undefined>(undefined);
  const dragging = useRef(false);

  // sync slider from server config unless the user is dragging it
  useEffect(() => {
    if (config && !dragging.current) setThrottle(config.flush_interval_ms);
  }, [config]);

  // global "/" focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onThrottle = (v: number) => {
    dragging.current = true;
    setThrottle(v);
    clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => {
      sendConfig(v);
      dragging.current = false;
    }, 220);
  };

  const clearAll = async () => {
    try {
      await fetch(apiUrl("/api/clear"), { method: "POST" });
    } catch {
      /* noop */
    }
    clearLocal();
  };

  return (
    <div className="glass flex flex-wrap items-center gap-2.5 px-3 py-2.5">
      <label className="flex min-w-[200px] flex-1 items-center gap-2.5 rounded-xl border border-white/[0.06] bg-ink-950/70 px-3 py-2">
        <Search size={15} className="text-white/30" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value.trim())}
          placeholder="Поиск по пути, IP, модели, телу…  ( / )"
          className="w-full bg-transparent font-mono text-[13px] text-white/90 outline-none placeholder:text-white/25"
        />
      </label>

      <div className="flex gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={clsx(
              "rounded-lg border px-3 py-2 text-xs font-semibold transition",
              filter === f.key
                ? "border-accent/50 bg-gradient-to-br from-accent/30 to-cyan2/20 text-white"
                : "border-white/[0.06] bg-ink-950/60 text-white/55 hover:border-white/15 hover:text-white",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      <button
        onClick={togglePause}
        className={clsx(
          "flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition",
          paused
            ? "border-warn/40 bg-warn/10 text-warn"
            : "border-transparent bg-brand-grad text-white shadow-glow",
        )}
      >
        {paused ? <Play size={13} /> : <Pause size={13} />}
        {paused ? "Возобновить" : "Live"}
      </button>

      <div
        className="flex items-center gap-2.5 rounded-xl border border-white/[0.06] bg-ink-950/60 px-3 py-2 text-xs text-white/55"
        title="Минимальная задержка между обновлениями — анти-спам"
      >
        <Timer size={14} className="text-accent-glow" />
        <input
          type="range"
          min={0}
          max={3000}
          step={50}
          value={throttle}
          onChange={(e) => onThrottle(+e.target.value)}
          className="w-[120px]"
        />
        <b className="min-w-[54px] text-right font-mono text-white/85">{throttle}ms</b>
      </div>

      <button
        onClick={clearAll}
        className="flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-ink-950/60 px-3 py-2 text-xs font-semibold text-white/55 transition hover:border-err/40 hover:text-err"
      >
        <Trash2 size={13} /> Очистить
      </button>
    </div>
  );
}
