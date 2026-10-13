import { useEffect, useState } from "react";
import { Header } from "./components/Header";
import { StatsBar } from "./components/StatsBar";
import { Toolbar } from "./components/Toolbar";
import { RequestFeed } from "./components/RequestFeed";
import { DetailPanel } from "./components/DetailPanel";
import { EngineLoadBar } from "./components/EngineLoadBar";
import { useLogStream } from "./ws";
import { useStore } from "./store";

const WINDOW_S = 60;

export default function App() {
  const { sendConfig } = useLogStream();
  const [rpm, setRpm] = useState(0);
  const [buckets, setBuckets] = useState<number[]>(() => new Array(WINDOW_S).fill(0));
  const select = useStore((s) => s.select);

  // 1s tick: compute rolling req/min + per-second buckets; prune rateTimes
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
      const win = times.filter((t) => now - t <= WINDOW_S);
      setRpm(win.length);
      const b = new Array(WINDOW_S).fill(0);
      for (const t of win) {
        const idx = WINDOW_S - 1 - Math.floor(now - t);
        if (idx >= 0 && idx < WINDOW_S) b[idx]++;
      }
      setBuckets(b);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  // Esc clears the selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(document.activeElement instanceof HTMLInputElement)) select(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);

  return (
    <div className="flex h-screen flex-col gap-3.5 p-4">
      <Header rpm={rpm} />
      <StatsBar rpm={rpm} buckets={buckets} />
      <EngineLoadBar />
      <Toolbar sendConfig={sendConfig} />
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3.5 lg:grid-cols-[1.15fr_1fr]">
        <RequestFeed />
        <DetailPanel />
      </main>
    </div>
  );
}
