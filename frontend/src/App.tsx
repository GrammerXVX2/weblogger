import { useEffect, useMemo, useRef, useState } from "react";
import { TopBar } from "./components/TopBar";
import { StatsBar } from "./components/StatsBar";
import { RequestFeed } from "./components/RequestFeed";
import { DetailPanel } from "./components/DetailPanel";
import { useLogStream } from "./ws";
import { useStore } from "./store";
import { useLocalSettings } from "./localSettings";
import { groupTurns } from "./lib/turns";
import { matchesEntry } from "./lib/format";

const WINDOW_S = 60;
const DETAIL_WIDTH_DEFAULT = 560;

export default function App() {
  useLogStream();
  const [rpm, setRpm] = useState(0);
  const select = useStore((s) => s.select);
  const selectedId = useStore((s) => s.selectedId);
  const detailWidth = useLocalSettings((s) => s.detailWidth);
  const setDetailWidth = useLocalSettings((s) => s.setDetailWidth);
  // ≥1280 — основная схема: панель docked; 768–1280 — выдвижная справа (§2).
  const [isWide, setIsWide] = useState(() => window.matchMedia("(min-width: 1280px)").matches);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1280px)");
    const onChange = (ev: MediaQueryListEvent) => setIsWide(ev.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // 1s tick: rolling req/min; prune rateTimes
  useEffect(() => {
    const tick = () => {
      const now = Date.now() / 1000;
      const st = useStore.getState();
      const pruned = st.rateTimes.filter((t) => now - t <= 120);
      useStore.setState({ rateTimes: pruned });
      // При выборе модели активность считаем по её записям, иначе — по общему
      // потоку (быстрый путь rateTimes).
      const times = st.model
        ? st.entries.filter((e) => e.model === st.model).map((e) => e.ts)
        : pruned;
      setRpm(times.filter((t) => now - t <= WINDOW_S).length);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  // Ведра активности для графика: 24 × 5с скользящее окно последних 2 минут.
  const buckets = useMemo(() => {
    const st = useStore.getState();
    const times = st.model
      ? st.entries.filter((e) => e.model === st.model).map((e) => e.ts)
      : st.rateTimes;
    const now = Date.now() / 1000;
    const N = 24;
    const W = 5;
    const out = new Array<number>(N).fill(0);
    for (const t of times) {
      const age = now - t;
      if (age < 0 || age > N * W) continue;
      const idx = N - 1 - Math.floor(age / W);
      out[idx] += 1;
    }
    return out;
    // rpm в зависимостях: пересчитывать ведра раз в секунду, тик обновляет состояние.
  }, [rpm]);

  // Клавиатура (§3): Esc — снять выделение, ↑/↓ — по видимым записям, Enter — открыть.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const typing =
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement;
      if (e.key === "Escape") {
        if (!typing) select(null);
        return;
      }
      if (typing) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "Enter") return;
      const st = useStore.getState();
      // Тот же список, что рендерит лента: фильтр → группировка в ходы → ведущие.
      const visible = groupTurns(
        st.entries.filter(
          (en) => (!st.model || en.model === st.model) && matchesEntry(en, st.filter, st.query),
        ),
      ).map((t) => t.lead);
      if (!visible.length) return;
      e.preventDefault();
      const idx = visible.findIndex((en) => en.id === st.selectedId);
      if (e.key === "ArrowDown") {
        select(visible[idx < 0 ? 0 : Math.min(idx + 1, visible.length - 1)].id);
      } else if (e.key === "ArrowUp") {
        select(visible[idx < 0 ? visible.length - 1 : Math.max(idx - 1, 0)].id);
      } else if (st.selectedId == null) {
        select(visible[0].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);

  // Разделитель (§2): 4px strip, drag двигает detailWidth (320–720), dblclick — 480.
  const onSplitterDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = { startX: e.clientX, startW: detailWidth };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onSplitterMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    setDetailWidth(dragRef.current.startW + (dragRef.current.startX - e.clientX));
  };
  const onSplitterUp = () => {
    dragRef.current = null;
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <TopBar rpm={rpm} />
      <StatsBar buckets={buckets} />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col [&>*]:min-h-0 [&>*]:flex-1">
          <RequestFeed />
        </div>
        {isWide ? (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={onSplitterDown}
              onPointerMove={onSplitterMove}
              onPointerUp={onSplitterUp}
              onDoubleClick={() => setDetailWidth(DETAIL_WIDTH_DEFAULT)}
              className="w-1 shrink-0 cursor-col-resize touch-none select-none bg-border-subtle transition-colors hover:bg-accent/40"
            />
            <aside
              className="flex shrink-0 flex-col border-l border-border bg-bg-raised [&>*]:min-h-0 [&>*]:flex-1"
              style={{ width: detailWidth }}
            >
              <DetailPanel />
            </aside>
          </>
        ) : selectedId != null ? (
          <>
            <div className="fixed inset-0 z-30 bg-black/50" onClick={() => select(null)} />
            <aside className="fixed inset-y-0 right-0 z-40 flex w-[min(560px,85vw)] flex-col border-l border-border bg-bg-raised [&>*]:min-h-0 [&>*]:flex-1">
              <DetailPanel />
            </aside>
          </>
        ) : null}
      </div>
    </div>
  );
}
