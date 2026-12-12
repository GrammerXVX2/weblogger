import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronDown, Loader2, Pause, Play, RefreshCw, Trash2 } from "lucide-react";
import { useStore } from "../store";
import { useLocalSettings } from "../localSettings";
import { apiUrl } from "../ws";
import { fmtClock, matchesEntry } from "../lib/format";
import type { StatusFilter } from "../types";

const FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "2", label: "2xx" },
  { key: "4", label: "4xx" },
  { key: "5", label: "5xx" },
];

/** Запись и в localSettings (источник правды §6), и в стор-зеркало:
 *  на сторе агента D сеттер делегирует туда же — запись идемпотентна. */
function writeQuery(q: string) {
  useLocalSettings.getState().setQuery(q);
  useStore.getState().setQuery(q);
}
function writeFilter(f: StatusFilter) {
  useLocalSettings.getState().setFilter(f);
  useStore.getState().setFilter(f);
}
function writeModel(m: string | null) {
  useLocalSettings.getState().setModel(m);
  useStore.getState().setModel(m);
}
/** Пауза целевым значением: безопасно и для базового стора (toggle),
 *  и для стора агента D (зеркало уже синхронизировано подпиской). */
function writePaused(next: boolean) {
  useLocalSettings.setState({ paused: next });
  const fresh = useStore.getState();
  if (fresh.paused !== next) fresh.togglePause();
}

export function TopBar({ rpm }: { rpm: number }) {
  const conn = useStore((s) => s.conn);
  const config = useStore((s) => s.config);
  const paused = useStore((s) => s.paused);
  const filter = useStore((s) => s.filter);
  const model = useStore((s) => s.model);
  const clearLocal = useStore((s) => s.clearLocal);
  const entries = useStore((s) => s.entries);
  const throttleMs = useLocalSettings((s) => s.throttleMs);

  const [queryInput, setQueryInput] = useState(() => useLocalSettings.getState().query);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounce = useRef<number | undefined>(undefined);

  // Поиск (§6.3): дебаунс 150мс, «/» — фокус, Esc в поле — очистка.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(document.activeElement instanceof HTMLInputElement)) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onSearch = (v: string) => {
    setQueryInput(v);
    clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => writeQuery(v.trim()), 150);
  };
  const clearSearch = () => {
    clearTimeout(debounce.current);
    setQueryInput("");
    writeQuery("");
  };

  // Счётчики сегментов фильтра — по буферу с учётом поиска и модели.
  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { all: 0, "2": 0, "4": 0, "5": 0 };
    for (const e of entries) {
      if (model && e.model !== model) continue;
      if (!matchesEntry(e, "all", useLocalSettings.getState().query)) continue;
      c.all++;
      const s = e.status ?? 0;
      if (s >= 500) c["5"]++;
      else if (s >= 400) c["4"]++;
      else if (s >= 200 && s < 300) c["2"]++;
    }
    return c;
  }, [entries, model]);

  const clearAll = async () => {
    try {
      await fetch(apiUrl("/api/clear"), { method: "POST" });
    } catch {
      /* noop */
    }
    clearLocal();
  };

  return (
    <header className="flex min-h-11 flex-wrap items-center gap-2 border-b border-border bg-bg-raised px-3 py-1">
      {/* 1. Идентичность */}
      <div className="flex items-baseline gap-1.5" title={config?.upstream ?? "upstream"}>
        <span className="text-[13px] font-semibold leading-none text-text-primary">WebLogger</span>
        <span className="font-mono text-[11px] leading-none text-text-faint">liteProxy</span>
      </div>

      {/* 2. Соединение */}
      <span
        title={
          conn === "online"
            ? "соединение живое"
            : conn === "connecting"
              ? "подключение…"
              : "соединение потеряно — переподключение"
        }
        className={clsx(
          "ml-1 h-2 w-2 shrink-0 rounded-full",
          conn === "online" ? "bg-ok" : conn === "connecting" ? "animate-pulse bg-warn" : "bg-err",
        )}
      />

      {/* 3. Поиск */}
      <input
        ref={inputRef}
        value={queryInput}
        onChange={(e) => onSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") clearSearch();
        }}
        placeholder="Поиск… (/)"
        className="h-7 w-[240px] rounded border border-border bg-bg-inset px-2 font-mono text-[12px] text-text-primary outline-none transition-all placeholder:text-text-faint focus:w-[320px] focus:border-accent"
      />

      {/* 4. Фильтр статусов */}
      <div className="flex h-7 items-center overflow-hidden rounded border border-border">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => writeFilter(f.key)}
            className={clsx(
              "flex h-full items-center gap-1 px-2 text-[11px] font-medium transition-colors",
              filter === f.key ? "bg-bg-overlay text-text-primary" : "text-text-muted hover:text-text-secondary",
            )}
          >
            {f.label}
            <span className="font-mono text-[10px] tabular-nums text-text-faint">{counts[f.key]}</span>
          </button>
        ))}
      </div>

      {/* 5. Модели */}
      <ModelDropdown />

      {/* 6. Троттлинг (только локально) */}
      <label
        className="flex h-7 items-center gap-2 rounded border border-border px-2"
        title="задержка обновления ленты (локальная)"
      >
        <input
          type="range"
          min={0}
          max={3000}
          step={50}
          value={throttleMs}
          onChange={(e) => useLocalSettings.getState().setThrottleMs(+e.target.value)}
          className="w-[90px]"
        />
        <span className="min-w-[46px] text-right font-mono text-[11px] tabular-nums text-text-secondary">
          {throttleMs}ms
        </span>
      </label>

      {/* 7. Пауза */}
      <button
        onClick={() => writePaused(!paused)}
        className={clsx(
          "flex h-7 items-center gap-1.5 rounded border px-2 text-[11px] font-medium transition-colors",
          paused
            ? "border-warn/40 text-warn hover:bg-warn/10"
            : "border-border text-text-secondary hover:text-text-primary",
        )}
        title={paused ? "возобновить ленту" : "приостановить ленту"}
      >
        {paused ? <Play size={12} /> : <Pause size={12} />}
        {paused ? "пауза" : "live"}
      </button>

      {/* 8. Очистить */}
      <button
        onClick={clearAll}
        className="flex h-7 items-center gap-1.5 rounded border border-border px-2 text-[11px] font-medium text-text-secondary transition-colors hover:border-err/40 hover:text-err"
        title="очистить буфер на сервере и локально"
      >
        <Trash2 size={12} /> очистить
      </button>

      {/* 9. Частота */}
      <span className="ml-auto font-mono text-[11px] tabular-nums text-text-muted">{rpm} r/min</span>
    </header>
  );
}

/** §6.5: живой список моделей с апстрима ∪ трафик ∪ движки; выбор персистится. */
function ModelDropdown() {
  const model = useStore((s) => s.model);
  const entries = useStore((s) => s.entries);
  const load = useStore((s) => s.load);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<string[] | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const fetchList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // Богатый эндпоинт WebLogger (кэш 30с + last_seen_ts); фолбэк — прокси
      // /v1/models (OpenAI-формат), если сервис ещё без бэкенд-апгрейда.
      let res = await fetch(apiUrl("/api/models"));
      if (!res.ok) res = await fetch(apiUrl("/v1/models"));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload: unknown = await res.json();
      const items =
        payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
          ? ((payload as { data: unknown[] }).data as { id?: unknown }[])
          : null;
      if (!items) throw new Error("unexpected response shape");
      setLive(items.map((it) => String(it.id ?? "")).filter(Boolean));
    } catch (e) {
      setError(e instanceof Error ? e.message : "ошибка запроса");
    } finally {
      setLoading(false);
    }
  }, []);

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) void fetchList();
  };

  // Клик мимо — закрыть.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Последнее появление модели в трафике (entries — от новых к старым).
  const lastSeen = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries) if (e.model && !m.has(e.model)) m.set(e.model, e.ts);
    return m;
  }, [entries]);

  const models = useMemo(() => {
    const set = new Set<string>();
    if (live) for (const id of live) set.add(id);
    for (const e of entries) if (e.model) set.add(e.model);
    for (const l of load) if (l.model) set.add(l.model);
    if (model) set.add(model);
    return [...set].sort();
  }, [live, entries, load, model]);

  return (
    <div ref={rootRef} className="relative">
      <button
        onClick={() => toggle(!open)}
        className={clsx(
          "flex h-7 max-w-[180px] items-center gap-1 rounded border px-2 font-mono text-[12px] transition-colors",
          model
            ? "border-accent/50 text-text-primary"
            : "border-border text-text-secondary hover:text-text-primary",
        )}
        title="фильтр по модели"
      >
        <span className="truncate">{model ?? "модели"}</span>
        <ChevronDown size={12} className={clsx("shrink-0 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="panel absolute right-0 top-8 z-50 w-[320px] p-1">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-medium text-text-muted">Модели</span>
            <button
              onClick={() => void fetchList()}
              className="text-text-muted transition-colors hover:text-text-primary"
              title="обновить список"
            >
              {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            </button>
          </div>
          {error ? (
            <div className="px-2 py-3 text-center">
              <div className="text-[11px] text-err">Не удалось получить список</div>
              <button
                onClick={() => void fetchList()}
                className="mt-1 text-[11px] text-accent underline-offset-2 hover:underline"
              >
                повторить
              </button>
            </div>
          ) : models.length === 0 ? (
            <div className="px-2 py-4 text-center text-[12px] text-text-muted">
              {loading ? "Загрузка…" : "Модели не найдены"}
            </div>
          ) : (
            <div className="max-h-[360px] overflow-y-auto">
              <Row
                id={null}
                label="Все модели"
                active={model == null}
                lastSeen={undefined}
                onPick={() => {
                  writeModel(null);
                  setOpen(false);
                }}
              />
              {models.map((id) => (
                <Row
                  key={id}
                  id={id}
                  active={model === id}
                  lastSeen={lastSeen.get(id)}
                  onPick={() => {
                    writeModel(id);
                    setOpen(false);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Row({
  id,
  label,
  active,
  lastSeen,
  onPick,
}: {
  id: string | null;
  label?: string;
  active: boolean;
  lastSeen?: number;
  onPick: () => void;
}) {
  return (
    <button
      onClick={onPick}
      className={clsx(
        "block w-full rounded px-2 py-1.5 text-left transition-colors",
        active ? "bg-bg-overlay" : "hover:bg-bg-overlay/60",
      )}
    >
      <span
        className={clsx(
          "block truncate font-mono text-[12px]",
          active ? "text-text-primary" : "text-text-secondary",
        )}
      >
        {label ?? id}
      </span>
      {id != null && (
        <span className="block font-mono text-[10px] text-text-faint">
          {lastSeen != null
            ? `последний раз в трафике: ${fmtClock(lastSeen)}`
            : "не видно в трафике"}
        </span>
      )}
    </button>
  );
}
