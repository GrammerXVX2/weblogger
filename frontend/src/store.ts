import { create } from "zustand";
import type { Config, EngineLoad, LogEntry, Stats, StatusFilter } from "./types";
import { getLocalSettings, useLocalSettings } from "./localSettings";

const MAX_ENTRIES = 1500;

export type ConnState = "connecting" | "online" | "offline";

interface State {
  entries: LogEntry[]; // newest first
  byId: Map<number, LogEntry>;
  selectedId: number | null;
  paused: boolean; // зеркало localSettings.paused
  pending: LogEntry[];
  // filter/query/model — зеркала localSettings (персист, design-v2 §6);
  // сеттеры делегируют туда, сюда приходят только через subscribe.
  filter: StatusFilter;
  query: string;
  model: string | null; // выбранная модель (null = все)
  throttleMs: number; // зеркало localSettings.throttleMs — темп влива ленты
  stats: Stats;
  config: Config | null; // DISPLAY-ONLY: ни во что из контролов не пишется
  conn: ConnState;
  rateTimes: number[]; // epoch seconds, for activity chart / rate
  load: EngineLoad[];

  // actions
  init: (entries: LogEntry[], stats: Stats, config: Config) => void;
  ingest: (entries: LogEntry[], stats: Stats) => void;
  select: (id: number | null) => void;
  togglePause: () => void;
  flushPending: () => void;
  setFilter: (f: StatusFilter) => void;
  setQuery: (q: string) => void;
  setModel: (m: string | null) => void;
  setConfig: (c: Config) => void; // только дисплей (§6): в контролы не пишется
  setConn: (c: ConnState) => void;
  setLoad: (l: EngineLoad[]) => void;
  clearLocal: () => void;
}

const trim = (entries: LogEntry[], byId: Map<number, LogEntry>) => {
  if (entries.length > MAX_ENTRIES) {
    const removed = entries.splice(MAX_ENTRIES);
    for (const r of removed) byId.delete(r.id);
  }
};

/**
 * Слить готовые записи в ленту (newest first). Вызывается из ingest,
 * togglePause и flushPending — единая точка, где pending превращается
 * в entries. Замена по тому же id — завершение «в полёте»: строка не прыгает.
 */
const mergeInto = (
  incoming: LogEntry[],
  entries: LogEntry[],
  byId: Map<number, LogEntry>,
): { entries: LogEntry[]; byId: Map<number, LogEntry>; rateTimes: number[] | null } => {
  let rateTimes: number[] | null = null;
  for (const e of incoming) {
    const prev = byId.get(e.id);
    if (prev) {
      byId.set(e.id, e);
      const at = entries.indexOf(prev);
      if (at >= 0) entries[at] = e;
      continue;
    }
    byId.set(e.id, e);
    entries.unshift(e);
    (rateTimes ??= []).push(e.ts);
  }
  trim(entries, byId);
  return { entries, byId, rateTimes };
};

export const useStore = create<State>((set, get) => {
  // Гидрация из localSettings один раз при создании стора: персист уже
  // синхронизировал localStorage в create(persist(...)).
  const ls = getLocalSettings();

  // Пуш от localSettings -> зеркало в сторе (реактивность компонентов,
  // читающих useStore). Сеттеры стора пишут только в localSettings.
  useLocalSettings.subscribe((s) => {
    const st = get();
    if (
      st.filter !== s.filter ||
      st.query !== s.query ||
      st.model !== s.model ||
      st.paused !== s.paused ||
      st.throttleMs !== s.throttleMs
    ) {
      set({
        filter: s.filter,
        query: s.query,
        model: s.model,
        paused: s.paused,
        throttleMs: s.throttleMs,
      });
    }
    // Паузу сняли (локально или после перезагрузки) — вливаем накопленное.
    if (!s.paused && st.paused && st.pending.length) get().flushPending();
  });

  return {
    entries: [],
    byId: new Map(),
    selectedId: null,
    paused: ls.paused,
    pending: [],
    filter: ls.filter,
    query: ls.query,
    model: ls.model,
    throttleMs: ls.throttleMs,
    stats: { total: 0, errors: 0, buffered: 0 },
    config: null,
    conn: "connecting",
    rateTimes: [],
    load: [],

    init: (entries, stats, config) => {
      // server sends oldest→newest; we keep newest first
      const ordered = [...entries].reverse();
      const byId = new Map<number, LogEntry>();
      for (const e of ordered) byId.set(e.id, e);
      set({
        entries: ordered,
        byId,
        stats,
        config, // только отображение (§6)
        pending: [],
        rateTimes: ordered.map((e) => e.ts),
      });
    },

    ingest: (incoming, stats) => {
      const s = get();
      if (s.paused) {
        set({ pending: [...incoming, ...s.pending], stats });
        return;
      }
      if (s.throttleMs <= 0) {
        // 0 = вливать сразу (§6)
        const byId = new Map(s.byId);
        const entries = s.entries.slice();
        const { rateTimes } = mergeInto(incoming, entries, byId);
        set({
          entries,
          byId,
          stats,
          rateTimes: rateTimes ? [...s.rateTimes, ...rateTimes] : s.rateTimes,
        });
        return;
      }
      // Троттлинг: батч копится в pending, влив — не чаще throttleMs.
      // Таймер крайнего срока гарантирует, что последний батч не зависнет.
      const pending = [...incoming, ...s.pending];
      if (throttleTimer !== undefined) {
        set({ pending, stats });
        return;
      }
      const flush = () => {
        throttleTimer = undefined;
        const st = get();
        if (st.paused || !st.pending.length) {
          if (!st.pending.length) set({ pending: [] });
          return;
        }
        const byId = new Map(st.byId);
        const entries = st.entries.slice();
        const batch = st.pending;
        const { rateTimes } = mergeInto(batch, entries, byId);
        set({
          entries,
          byId,
          pending: [],
          rateTimes: rateTimes ? [...st.rateTimes, ...rateTimes] : st.rateTimes,
        });
      };
      throttleTimer = window.setTimeout(flush, s.throttleMs);
      set({ pending, stats });
    },

    select: (id) => set({ selectedId: id }),

    togglePause: () => {
      // Единственный источник правды — localSettings; зеркало обновится
      // в subscribe (там же дофлешится pending при возобновлении).
      useLocalSettings.getState().togglePaused();
    },

    flushPending: () => {
      const s = get();
      if (!s.pending.length) return;
      // крайний срок больше не нужен — вливаем сейчас
      if (throttleTimer !== undefined) {
        clearTimeout(throttleTimer);
        throttleTimer = undefined;
      }
      if (s.paused) return; // resume сделает влив через subscribe
      const byId = new Map(s.byId);
      const entries = s.entries.slice();
      const { rateTimes } = mergeInto(s.pending, entries, byId);
      set({
        pending: [],
        entries,
        byId,
        rateTimes: rateTimes ? [...s.rateTimes, ...rateTimes] : s.rateTimes,
      });
    },

    setFilter: (f) => useLocalSettings.getState().setFilter(f),
    setQuery: (q) => useLocalSettings.getState().setQuery(q),
    setModel: (m) => useLocalSettings.getState().setModel(m),
    setConfig: (config) => set({ config }),
    setConn: (conn) => set({ conn }),
    setLoad: (load) => set({ load }),

    clearLocal: () => {
      if (throttleTimer !== undefined) {
        clearTimeout(throttleTimer);
        throttleTimer = undefined;
      }
      set({
        entries: [],
        byId: new Map(),
        pending: [],
        selectedId: null,
        rateTimes: [],
        stats: { total: 0, errors: 0, buffered: 0 },
      });
    },
  };
});

/** Таймер отложенного влива (trailing edge троттлинга). */
let throttleTimer: number | undefined;
