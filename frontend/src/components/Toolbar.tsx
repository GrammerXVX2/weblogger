import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Pause, Play, Trash2, Timer, Boxes } from "lucide-react";
import clsx from "clsx";
import { useStore } from "../store";
import { useLocalSettings } from "../localSettings";
import { apiUrl } from "../ws";
import type { StatusFilter } from "../types";

const FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "2", label: "2xx" },
  { key: "4", label: "4xx" },
  { key: "5", label: "5xx" },
];

export function Toolbar() {
  const { filter, setFilter, query, setQuery, paused, togglePause, clearLocal } = useStore();
  const entries = useStore((s) => s.entries);
  const load = useStore((s) => s.load);
  const model = useStore((s) => s.model);
  const setModel = useStore((s) => s.setModel);
  // Локальный троттлинг (design-v2 §6): пишем в localSettings, сервер не трогаем.
  const throttleMs = useStore((s) => s.throttleMs);
  const setThrottleMs = (ms: number) => useLocalSettings.getState().setThrottleMs(ms);
  const [throttle, setThrottle] = useState(throttleMs);

  // Список моделей для селектора: всё, что встречалось в трафике, плюс модели
  // из строки движков. Выбранную держим в списке всегда, чтобы не исчезала
  // после очистки буфера.
  const models = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) if (e.model) set.add(e.model);
    for (const l of load) if (l.model) set.add(l.model);
    if (model) set.add(model);
    return [...set].sort();
  }, [entries, load, model]);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounce = useRef<number | undefined>(undefined);
  const dragging = useRef(false);

  // sync slider from localSettings (no server sync, §6) unless dragging
  useEffect(() => {
    if (!dragging.current) setThrottle(throttleMs);
  }, [throttleMs]);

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
      setThrottleMs(v);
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

      <label
        className="flex items-center gap-2 rounded-xl border border-white/[0.06] bg-ink-950/70 px-3 py-2 text-xs"
        title="Смотреть логи и метрики только по одной модели"
      >
        <Boxes size={14} className={model ? "text-accent-glow" : "text-white/30"} />
        <select
          value={model ?? ""}
          onChange={(e) => setModel(e.target.value || null)}
          className="max-w-[180px] cursor-pointer bg-transparent font-mono text-[12.5px] font-semibold text-white/85 outline-none"
        >
          <option value="" className="bg-ink-950 text-white">
            Все модели
          </option>
          {models.map((m) => (
            <option key={m} value={m} className="bg-ink-950 text-white">
              {m}
            </option>
          ))}
        </select>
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
