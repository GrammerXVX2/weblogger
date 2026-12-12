// STUB: replaced by agent D (feat/v2-local-settings commit 81f6ce2 provides the canonical
// implementation with the same API: filter/query/model/paused/throttleMs/detailWidth
// persisted under "weblogger-ui-v2"). DetailTab/expandedTurns live there too.
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { StatusFilter } from "./types";

interface LocalSettingsState {
  filter: StatusFilter;
  query: string;
  model: string | null;
  paused: boolean;
  throttleMs: number;
  detailWidth: number;
  setFilter: (f: StatusFilter) => void;
  setQuery: (q: string) => void;
  setModel: (m: string | null) => void;
  togglePaused: () => void;
  setThrottleMs: (ms: number) => void;
  setDetailWidth: (px: number) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const useLocalSettings = create<LocalSettingsState>()(
  persist(
    (set) => ({
      filter: "all",
      query: "",
      model: null,
      paused: false,
      throttleMs: 400,
      detailWidth: 480,
      setFilter: (filter) => set({ filter }),
      setQuery: (query) => set({ query }),
      setModel: (model) => set({ model }),
      togglePaused: () => set((s) => ({ paused: !s.paused })),
      setThrottleMs: (ms) => set({ throttleMs: clamp(Math.round(ms) || 0, 0, 3000) }),
      setDetailWidth: (px) => set({ detailWidth: clamp(Math.round(px), 320, 720) }),
    }),
    { name: "weblogger-ui-v2" },
  ),
);

/** Доступ без хука — для любой логики вне React. */
export const getLocalSettings = (): LocalSettingsState => useLocalSettings.getState();
