import { motion } from "framer-motion";
import { Radio, Server, Activity } from "lucide-react";
import { useStore } from "../store";

export function Header({ rpm }: { rpm: number }) {
  const conn = useStore((s) => s.conn);
  const config = useStore((s) => s.config);
  const online = conn === "online";

  return (
    <header className="flex flex-wrap items-center gap-4">
      <div className="flex items-center gap-3">
        <motion.div
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 260, damping: 18 }}
          className="grid h-10 w-10 place-items-center rounded-xl bg-brand-grad text-[19px] shadow-glow"
        >
          📡
        </motion.div>
        <div>
          <h1 className="flex items-center gap-2 text-[16px] font-bold leading-none tracking-tight">
            WebLogger
            <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/50">
              liteProxy
            </span>
          </h1>
          <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[11px] text-white/35">
            <Server size={11} /> {config?.upstream ?? "upstream"}
          </div>
        </div>
      </div>

      <div className="ml-auto flex items-center gap-2.5">
        <div className="flex items-center gap-2 rounded-full border border-white/[0.07] bg-white/[0.03] px-3 py-1.5 text-xs text-white/60">
          <Activity size={13} className="text-accent-glow" />
          <span className="font-mono font-semibold text-white/80 tabular-nums">{rpm}</span>
          <span className="text-white/35">req/min</span>
        </div>
        <div className="flex items-center gap-2 rounded-full border border-white/[0.07] bg-white/[0.03] px-3 py-1.5 text-xs">
          <span className="relative flex h-2 w-2">
            {online && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok/70" />
            )}
            <span
              className="relative inline-flex h-2 w-2 rounded-full"
              style={{ background: online ? "#34d399" : conn === "connecting" ? "#fbbf24" : "#f87171" }}
            />
          </span>
          <Radio size={12} className="text-white/40" />
          <span className="text-white/60">
            {online ? "в эфире" : conn === "connecting" ? "подключение…" : "переподключение…"}
          </span>
        </div>
      </div>
    </header>
  );
}
