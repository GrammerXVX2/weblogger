import { memo } from "react";
import clsx from "clsx";
import type { LogEntry } from "../types";
import { fmtDur, fmtTime, methodColor, statusColor } from "../lib/format";

interface Props {
  e: LogEntry;
  selected: boolean;
  recent: boolean;
  onClick: () => void;
}

function RowInner({ e, selected, recent, onClick }: Props) {
  const sc = statusColor(e.status);
  const tok = e.metrics?.eval_tokens != null ? `${e.metrics.eval_tokens} tok` : "";

  return (
    <div
      onClick={onClick}
      className={clsx(
        "group relative grid cursor-pointer grid-cols-[3px_56px_1fr_auto] items-center gap-3 border-b border-white/[0.045] py-2.5 pr-3.5 transition-colors",
        selected ? "bg-gradient-to-r from-accent/[0.16] to-transparent" : "hover:bg-white/[0.03]",
      )}
    >
      <span className="h-8 self-center rounded-r" style={{ background: sc, width: 3 }} />
      <span className="text-center font-mono text-[11px] font-bold" style={{ color: methodColor(e.method) }}>
        {e.method}
      </span>

      <div className="min-w-0">
        <div className="truncate font-mono text-[13px] text-white/90">{e.path}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-white/35">
          <span className="font-mono text-white/55">{e.client_ip}</span>
          {e.model && (
            <span className="rounded-md border border-accent/25 bg-accent/[0.14] px-1.5 py-px text-[10px] font-semibold text-accent-glow">
              {e.model}
            </span>
          )}
          {e.stream && (
            <span className="rounded-md border border-cyan2/30 bg-cyan2/[0.14] px-1.5 py-px text-[10px] font-semibold text-cyan2">
              stream
            </span>
          )}
          <span>{fmtTime(e.ts)}</span>
          {tok && <span>· {tok}</span>}
        </div>
      </div>

      <div className="flex flex-col items-end gap-1">
        <span className="font-mono text-[12px] font-bold" style={{ color: sc }}>
          {e.status ?? "—"}
        </span>
        <span className="font-mono text-[11px] text-white/35">{fmtDur(e.duration_ms)}</span>
      </div>

      {recent && (
        <span className="pointer-events-none absolute inset-0 animate-flash bg-gradient-to-r from-accent/20 to-transparent" />
      )}
    </div>
  );
}

export const RequestRow = memo(RowInner);
