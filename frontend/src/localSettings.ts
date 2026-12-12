// STUB: replaced by agent D (canonical: feat/v2-local-settings, commit 81f6ce2).
// Временная заглушка local-настроек, чтобы ветка ленты собиралась независимо.
// API-контракт повторяет §6 spec: expandedTurns как Set<string>, toggleExpanded,
// resetFilters — при слиянии файл целиком заменяется канонической версией
// агента D (там expandedTurns персистится как string[]).
import { create } from "zustand";
import type { StatusFilter } from "./types";

export interface LocalSettingsState {
  filter: StatusFilter;
  query: string;
  model: string | null;
  paused: boolean;
  throttleMs: number;
  detailWidth: number;
  expandedTurns: Set<string>;
  detailTab: string;

  setFilter: (f: StatusFilter) => void;
  setQuery: (q: string) => void;
  setModel: (m: string | null) => void;
  togglePaused: () => void;
  setThrottleMs: (ms: number) => void;
  setDetailWidth: (px: number) => void;
  toggleExpanded: (key: string) => void;
  setDetailTab: (t: string) => void;
  resetFilters: () => void;
}

export const useLocalSettings = create<LocalSettingsState>((set, get) => ({
  filter: "all",
  query: "",
  model: null,
  paused: false,
  throttleMs: 400,
  detailWidth: 480,
  expandedTurns: new Set<string>(),
  detailTab: "conversation",

  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  setModel: (model) => set({ model }),
  togglePaused: () => set((s) => ({ paused: !s.paused })),
  setThrottleMs: (throttleMs) => set({ throttleMs }),
  setDetailWidth: (detailWidth) => set({ detailWidth }),
  toggleExpanded: (key) => {
    const cur = new Set(get().expandedTurns);
    if (cur.has(key)) cur.delete(key);
    else cur.add(key);
    set({ expandedTurns: cur });
  },
  setDetailTab: (detailTab) => set({ detailTab }),
  resetFilters: () => set({ query: "", filter: "all", model: null }),
}));
