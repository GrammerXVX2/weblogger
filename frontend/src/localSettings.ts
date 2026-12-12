/**
 * Локальные настройки пользователя (design-v2 §6): единственный источник
 * правды для фильтров, паузы, троттлинга и вида панели деталей. Персистятся
 * в localStorage под ключом "weblogger-ui-v2" — глобальной синхронизации
 * между инженерами больше нет, каждый браузер держит свою настройку,
 * и слайдер троттлинга не трогает сервер.
 *
 * Каноническая реализация: ветки соседних агентов несут STUB с тем же
 * API-контрактом — при слиянии побеждает этот файл.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { StatusFilter } from "./types";

export type DetailTab = "conversation" | "raw" | "metrics";

/** Границы ширины панели деталей (§5); разделитель в App ограничен ими же. */
const DETAIL_WIDTH_MIN = 320;
const DETAIL_WIDTH_MAX = 720;
/** Диапазон слайдера троттлинга (§6): 0 — вливать сразу. */
const THROTTLE_MIN = 0;
const THROTTLE_MAX = 3000;
/** Потолок списка развёрнутых ходов, чтобы localStorage не рос бесконечно. */
const MAX_EXPANDED = 500;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface LocalSettingsState {
  /** Фильтр статусов: все / 2xx / 4xx / 5xx. */
  filter: StatusFilter;
  /** Поиск по ленте (путь, модель, тело запроса/ответа…). */
  query: string;
  /** Выбранная модель (null = все). */
  model: string | null;
  /** Пауза ленты: новые запросы копятся в pending стора. */
  paused: boolean;
  /** Локальная задержка влива ленты, мс (0 = сразу). На сервер не влияет. */
  throttleMs: number;
  /** Ширина панели деталей, px. */
  detailWidth: number;
  /** Развёрнутые ходы (ключи turn_key). Массив — чтобы персистился как есть. */
  expandedTurns: string[];
  /** Активная вкладка панели деталей. */
  detailTab: DetailTab;

  setFilter: (f: StatusFilter) => void;
  setQuery: (q: string) => void;
  setModel: (m: string | null) => void;
  togglePaused: () => void;
  setThrottleMs: (ms: number) => void;
  setDetailWidth: (px: number) => void;
  toggleExpanded: (key: string) => void;
  setDetailTab: (t: DetailTab) => void;
  /** Сброс поисковых фильтров (кнопка «Сбросить фильтры» в пустой ленте). */
  resetFilters: () => void;
}

export const useLocalSettings = create<LocalSettingsState>()(
  persist(
    (set) => ({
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
      togglePaused: () => set((s) => ({ paused: !s.paused })),
      setThrottleMs: (ms) =>
        set({ throttleMs: clamp(Math.round(ms) || 0, THROTTLE_MIN, THROTTLE_MAX) }),
      setDetailWidth: (px) =>
        set({ detailWidth: clamp(Math.round(px), DETAIL_WIDTH_MIN, DETAIL_WIDTH_MAX) }),
      toggleExpanded: (key) =>
        set((s) => {
          const next = s.expandedTurns.includes(key)
            ? s.expandedTurns.filter((k) => k !== key)
            : [...s.expandedTurns, key];
          // старые ключи вытесняем — ходы давно вышли из буфера
          return { expandedTurns: next.slice(-MAX_EXPANDED) };
        }),
      setDetailTab: (detailTab) => set({ detailTab }),
      resetFilters: () => set({ query: "", filter: "all", model: null }),
    }),
    {
      name: "weblogger-ui-v2",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // действия не персистим — только данные
      partialize: (s) => ({
        filter: s.filter,
        query: s.query,
        model: s.model,
        paused: s.paused,
        throttleMs: s.throttleMs,
        detailWidth: s.detailWidth,
        expandedTurns: s.expandedTurns,
        detailTab: s.detailTab,
      }),
    },
  ),
);

/** Доступ без хука: для store.ts (зеркало) и любой логики вне React. */
export const getLocalSettings = (): LocalSettingsState => useLocalSettings.getState();
