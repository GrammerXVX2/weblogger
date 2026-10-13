import { useMemo } from "react";
import { motion } from "framer-motion";
import { useStore } from "../store";
import { fmtNum } from "../lib/format";
import { ActivityChart } from "./ActivityChart";

function Card({
  label,
  children,
  tone,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  tone?: string;
  className?: string;
}) {
  return (
    <motion.div
      layout
      className={`glass relative overflow-hidden px-4 py-3 ${className}`}
    >
      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-white/35">{label}</div>
      <div
        className="mt-1.5 font-mono text-2xl font-bold leading-none tabular-nums"
        style={tone ? { color: tone } : undefined}
      >
        {children}
      </div>
    </motion.div>
  );
}

export function StatsBar({ rpm, buckets }: { rpm: number; buckets: number[] }) {
  const stats = useStore((s) => s.stats);
  const entries = useStore((s) => s.entries);
  const model = useStore((s) => s.model);

  // Записи выбранной модели (или все). Метрики скорости/задержки и так считаются
  // по ленте, а при выборе модели ещё и «всего/ошибки/в буфере» берём по ней —
  // иначе это была бы средняя по всем моделям, что и просили убрать.
  const scoped = useMemo(
    () => (model ? entries.filter((e) => e.model === model) : entries),
    [entries, model],
  );

  const { avgLat, tps } = useMemo(() => {
    const recent = scoped.slice(0, 80);
    const lats = recent.map((e) => e.duration_ms).filter((x): x is number => x != null);
    const avg = lats.length ? lats.reduce((a, b) => a + b, 0) / lats.length : 0;
    const t = recent
      .map((e) => e.metrics?.tokens_per_sec)
      .filter((x): x is number => !!x);
    const tavg = t.length ? t.reduce((a, b) => a + b, 0) / t.length : 0;
    return { avgLat: avg, tps: tavg };
  }, [scoped]);

  // При фильтре по модели глобальные счётчики сервера не годятся — считаем по
  // буферу этой модели. Без фильтра берём сквозные счётчики (они за всё время).
  const total = model ? scoped.length : stats.total;
  const errors = model ? scoped.filter((e) => (e.status ?? 0) >= 400).length : stats.errors;
  const buffered = model ? scoped.length : stats.buffered || entries.length;
  const errRate = total ? (errors / total) * 100 : 0;

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      <Card label={model ? "Запросов (модель)" : "Всего запросов"}>{fmtNum(total)}</Card>
      <Card label="Ошибки" tone={errors ? "#f87171" : undefined}>
        {fmtNum(errors)}
        <span className="ml-1 text-sm font-medium text-white/35">
          {total ? errRate.toFixed(1) + "%" : ""}
        </span>
      </Card>
      <Card label="Ср. задержка">
        {Math.round(avgLat)}
        <span className="ml-0.5 text-sm font-medium text-white/35">ms</span>
      </Card>
      <Card label="Throughput" tone="#cdbcff">
        {tps ? tps.toFixed(0) : "0"}
        <span className="ml-0.5 text-sm font-medium text-white/35">tok/s</span>
      </Card>
      <Card label="В буфере">{fmtNum(buffered)}</Card>
      <Card label="Активность" className="!pb-0">
        {rpm}
        <span className="ml-0.5 text-sm font-medium text-white/35">/min</span>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-9">
          <ActivityChart buckets={buckets} />
        </div>
      </Card>
    </div>
  );
}
