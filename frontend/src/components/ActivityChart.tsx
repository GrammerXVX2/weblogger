import { Area, AreaChart, ResponsiveContainer, YAxis } from "recharts";

export function ActivityChart({ buckets }: { buckets: number[] }) {
  const data = buckets.map((v, i) => ({ i, v }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 6, right: 0, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="actGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#9d82ff" stopOpacity={0.65} />
            <stop offset="100%" stopColor="#22d3ee" stopOpacity={0.03} />
          </linearGradient>
        </defs>
        <YAxis hide domain={[0, (max: number) => Math.max(2, max)]} />
        <Area
          type="monotone"
          dataKey="v"
          stroke="#a78bff"
          strokeWidth={1.6}
          fill="url(#actGrad)"
          isAnimationActive={false}
          dot={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
