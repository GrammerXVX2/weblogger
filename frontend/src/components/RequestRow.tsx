import { memo } from "react";
import clsx from "clsx";
import { Paperclip } from "lucide-react";
import type { LogEntry } from "../types";
import { fmtDur, fmtTime, methodColor, statusColor } from "../lib/format";
import { uniqueMedia } from "./MediaGallery";

interface Props {
  e: LogEntry;
  selected: boolean;
  recent: boolean;
  onClick: () => void;
  /** Сколько обращений к модели стоил ход (реплика + шаги цикла). */
  calls?: number;
  /** Суммарные токены хода, а не одного обращения. */
  promptTokens?: number;
  evalTokens?: number;
}

function RowInner({ e, selected, recent, onClick, calls = 1, promptTokens, evalTokens }: Props) {
  const sc = statusColor(e.status);
  const inTok = promptTokens ?? e.metrics?.prompt_tokens;
  const outTok = evalTokens ?? e.metrics?.eval_tokens;
  // Вход и выход раздельно: суммарная цифра ничего не говорит о том, что
  // именно раздувает расход — контекст или ответ.
  const tok = inTok != null || outTok != null ? `${inTok ?? "—"} → ${outTok ?? "—"} tok` : "";
  // Реплика человека вместо пути: путь у всех запросов ZCode одинаковый.
  // У приватного ключа содержимого нет — показываем путь и метку.
  const title = e.user_prompt?.trim() || e.path;
  const media = uniqueMedia(e.media);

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
        <div
          className={clsx(
            "truncate text-[13px]",
            e.user_prompt ? "text-white/90" : "font-mono text-white/70",
          )}
          title={title}
        >
          {title}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-white/35">
          {e.user_name ? (
            <span
              className="font-semibold text-white/80"
              // Опознание по адресу — догадка: ключа в запросе не было.
              title={
                e.identity_source === "ip"
                  ? `${e.client_ip} — опознан по адресу, ключа в запросе не было`
                  : `${e.client_ip} · ключ ${e.key_id ?? ""}`
              }
            >
              {e.user_name}
              {e.identity_source === "ip" && <span className="text-white/35"> ~</span>}
            </span>
          ) : (
            <span className="font-mono text-white/55">{e.client_ip}</span>
          )}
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
          {calls > 1 && (
            <span
              className="rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-px text-[10px] font-semibold text-white/70"
              title="Обращений к модели в этом ходе, включая цикл инструментов"
            >
              ×{calls}
            </span>
          )}
          {e.private && (
            <span
              className="rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-px text-[10px] font-semibold text-white/60"
              title="Приватный ключ: содержимое запроса и ответа не сохраняется"
            >
              скрыто
            </span>
          )}
          {media.length > 0 && (
            <span
              className="flex items-center gap-1 rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-px text-[10px] font-semibold text-white/70"
              title={"Вложения: " + media.map((m) => m.name || m.mime || m.kind).join(", ")}
            >
              <Paperclip size={10} />
              {media.length}
            </span>
          )}
          {e.user_prompt && <span className="font-mono text-white/25">{e.path}</span>}
          <span>{fmtTime(e.ts)}</span>
          {tok && <span>· {tok}</span>}
        </div>
      </div>

      <div className="flex flex-col items-end gap-1">
        {e.in_flight ? (
          <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-cyan2">
            <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-cyan2" />
            идёт
          </span>
        ) : (
          <span className="font-mono text-[12px] font-bold" style={{ color: sc }}>
            {e.status ?? "—"}
          </span>
        )}
        <span className="font-mono text-[11px] text-white/35">
          {e.in_flight ? "" : fmtDur(e.duration_ms)}
        </span>
      </div>

      {recent && (
        <span className="pointer-events-none absolute inset-0 animate-flash bg-gradient-to-r from-accent/20 to-transparent" />
      )}
    </div>
  );
}

export const RequestRow = memo(RowInner);
