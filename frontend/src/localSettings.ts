// STUB: replaced by agent D (canonical: feat/v2-local-settings, commit 81f6ce2 —
// zustand persist, ключ "weblogger-ui-v2"; при слиянии файл целиком заменяется
// канонической версией, API-контракт тот же).
// Временная заглушка local-настроек для сборки ветки деталей (feat/v2-detail).
// Все поля и сеттеры §6: filter/query/model/paused/throttleMs/detailWidth/
// expandedTurns/detailTab + resetFilters.
import { create } from "zustand";
import type { StatusFilter } from "./types";

export type DetailTab = "conversation" | "raw" | "metrics";

export interface LocalSettingsState {
  filter: StatusFilter;
  query: string;
  model: string | null;
  paused: boolean;
  throttleMs: number;
  detailWidth: number;
  /** Развёрнутые ходы (ключи turn_key) — как в каноне, массив строк. */
  expandedTurns: string[];
  detailTab: DetailTab;

  setFilter: (f: StatusFilter) => void;
  setQuery: (q: string) => void;
  setModel: (m: string | null) => void;
  setPaused: (p: boolean) => void;
  setThrottleMs: (ms: number) => void;
  setDetailWidth: (px: number) => void;
  toggleExpanded: (key: string) => void;
  setDetailTab: (t: DetailTab) => void;
  resetFilters: () => void;
}

export const useLocalSettings = create<LocalSettingsState>((set, get) => ({
  filter: "all",
  query: "",
  model: null,
  paused: false,
  throttleMs: 400,
  detailWidth: 480,
  expandedTurns: [],
  detailTab: "conversation",

  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  setModel: (model) => set({ model }),
  setPaused: (paused) => set({ paused }),
  setThrottleMs: (throttleMs) => set({ throttleMs }),
  setDetailWidth: (detailWidth) => set({ detailWidth }),
  toggleExpanded: (key) => {
    const cur = get().expandedTurns;
    set({
      expandedTurns: cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key],
    });
  },
  setDetailTab: (detailTab) => set({ detailTab }),
  resetFilters: () => set({ query: "", filter: "all", model: null }),
}));
