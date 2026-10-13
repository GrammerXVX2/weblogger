import { create } from "zustand";
import type { Config, EngineLoad, LogEntry, Stats, StatusFilter } from "./types";

const MAX_ENTRIES = 1500;
const RECENT_MS = 1100;

export type ConnState = "connecting" | "online" | "offline";

interface State {
  entries: LogEntry[]; // newest first
  byId: Map<number, LogEntry>;
  selectedId: number | null;
  paused: boolean;
  pending: LogEntry[];
  recent: Set<number>; // ids animated as "just arrived"
  filter: StatusFilter;
  query: string;
  model: string | null; // выбранная модель (null = все)
  stats: Stats;
  config: Config | null;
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
  setConfig: (c: Config) => void;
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

export const useStore = create<State>((set, get) => ({
  entries: [],
  byId: new Map(),
  selectedId: null,
  paused: false,
  pending: [],
  recent: new Set(),
  filter: "all",
  query: "",
  model: null,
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
      config,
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
    const byId = new Map(s.byId);
    const entries = s.entries.slice();
    const recent = new Set(s.recent);
    const rateTimes = s.rateTimes.slice();
    for (const e of incoming) {
      const prev = byId.get(e.id);
      if (prev) {
        // Повтор с тем же id — это завершение запроса, показанного «в полёте».
        // Заменяем на месте: строка не должна прыгать в начало ленты.
        byId.set(e.id, e);
        const at = entries.indexOf(prev);
        if (at >= 0) entries[at] = e;
        continue;
      }
      byId.set(e.id, e);
      entries.unshift(e);
      recent.add(e.id);
      rateTimes.push(e.ts);
    }
    trim(entries, byId);
    set({ entries, byId, recent, stats, rateTimes });
    // clear "recent" flags shortly after, to stop re-animating on scroll
    const ids = incoming.map((e) => e.id);
    setTimeout(() => {
      const cur = new Set(get().recent);
      for (const id of ids) cur.delete(id);
      set({ recent: cur });
    }, RECENT_MS);
  },

  select: (id) => set({ selectedId: id }),

  togglePause: () => {
    const s = get();
    if (s.paused) {
      // resume: merge pending
      const byId = new Map(s.byId);
      const entries = s.entries.slice();
      for (const e of s.pending) {
        if (byId.has(e.id)) continue;
        byId.set(e.id, e);
        entries.unshift(e);
      }
      entries.sort((a, b) => b.id - a.id);
      trim(entries, byId);
      set({ paused: false, pending: [], entries, byId });
    } else {
      set({ paused: true });
    }
  },

  flushPending: () => {
    const s = get();
    const byId = new Map(s.byId);
    const entries = s.entries.slice();
    for (const e of s.pending) {
      if (byId.has(e.id)) continue;
      byId.set(e.id, e);
      entries.unshift(e);
    }
    entries.sort((a, b) => b.id - a.id);
    trim(entries, byId);
    set({ pending: [], entries, byId });
  },

  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  setModel: (model) => set({ model }),
  setConfig: (config) => set({ config }),
  setConn: (conn) => set({ conn }),
  setLoad: (load) => set({ load }),

  clearLocal: () =>
    set({
      entries: [],
      byId: new Map(),
      pending: [],
      selectedId: null,
      recent: new Set(),
      rateTimes: [],
      stats: { total: 0, errors: 0, buffered: 0 },
    }),
}));
