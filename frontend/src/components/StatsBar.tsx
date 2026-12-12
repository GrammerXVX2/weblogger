import { useMemo } from "react";
import { Area, AreaChart, ResponsiveContainer, YAxis } from "recharts";
import { useStore } from "../store";
import { fmtNum } from "../lib/format";

/**
 * Статусные панельки (возврат по запросу пользователя) в токенах v2:
 * плоские карточки на bg-raised, mono-цифры, семантические цвета статусов.
 * Шесть плиток: rpm-график, всего, ошибки (число + %), ср. задержка, ток/с,
 * в буфере. Считаются по текущему фильтру модели — как в старом StatsBar.
 */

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
    <div
      className={
        "relative overflow-hidden rounded-md border border-border-subtle bg-bg-raised px-3.5 py-2.5 " +
        className
      }
    >
      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-text-faint">
        {label}
      </div>
      <div
        className="mt-1 font-mono text-[22px] font-bold leading-none tabular-nums text-text-primary"
        style={tone ? { color: tone } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

/** Мини-график запросов/минуту: плоская area, цвет accent, без градиентных излишеств. */
function RpmChart({ buckets }: { buckets: number[] }) {
  const data = buckets.map((v, i) => ({ i, v }));
  return (
    <div className="relative overflow-hidden rounded-md border border-border-subtle bg-bg-raised px-3.5 py-2.5">
      <div className="flex items-baseline justify-between">
        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-text-faint">
          Активность
        </span>
        <span className="font-mono text-[11px] tabular-nums text-text-secondary">
          {buckets.length ? fmtNum(buckets.reduce((a, b) => a + b, 0)) : 0} з/мин
        </span>
      </div>
      <div className="mt-1 h-[34px]">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="rpmGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#8b9cf5" stopOpacity={0.55} />
                <stop offset="100%" stopColor="#8b9cf5" stopOpacity={0.04} />
              </linearGradient>
            </defs>
            <YAxis hide domain={[0, (max: number) => Math.max(2, max)]} />
            <Area
              type="monotone"
              dataKey="v"
              stroke="#8b9cf5"
              strokeWidth={1.5}
              fill="url(#rpmGrad)"
              isAnimationActive={false}
              dot={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export function StatsBar({ buckets }: { buckets: number[] }) {
  const stats = useStore((s) => s.stats);
  const entries = useStore((s) => s.entries);
  const model = useStore((s) => s.model);

  // Скоуп выбранной модели — как в старом StatsBar: при фильтре считаем по
  // буферу модели, без фильтра — сквозные счётчики сервера.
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

  const total = model ? scoped.length : stats.total;
  const errors = model ? scoped.filter((e) => (e.status ?? 0) >= 400).length : stats.errors;
  const buffered = model ? scoped.length : stats.buffered || entries.length;
  const errRate = total ? (errors / total) * 100 : 0;

  return (
    <div className="grid shrink-0 grid-cols-2 gap-2.5 px-3 pb-2.5 pt-2.5 sm:grid-cols-3 xl:grid-cols-6">
      <RpmChart buckets={buckets} />
      <Card label={model ? "Запросов (модель)" : "Всего запросов"}>{fmtNum(total)}</Card>
      <Card label="Ошибки" tone={errors ? "#f87171" : undefined}>
        {fmtNum(errors)}
        <span className="ml-1.5 text-[13px] font-medium text-text-faint">
          {total ? errRate.toFixed(1) + "%" : "—"}
        </span>
      </Card>
      <Card label="Ср. задержка">
        {Math.round(avgLat)}
        <span className="ml-1 text-[13px] font-medium text-text-faint">ms</span>
      </Card>
      <Card label="Ток/с" tone="#8b9cf5">
        {tps ? tps.toFixed(1) : "0.0"}
      </Card>
      <Card label="В буфере">{fmtNum(buffered)}</Card>
    </div>
  );
}
