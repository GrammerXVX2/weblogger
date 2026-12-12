import { memo } from "react";
import clsx from "clsx";
import { ChevronRight, EyeOff, Paperclip } from "lucide-react";
import type { LogEntry } from "../types";
import { fmtClock, fmtDur, fmtDurLong, fmtTok } from "../lib/format";
import { uniqueMedia } from "./MediaGallery";

/**
 * Строка ленты (design-v2 §3): ровно 40px, сетка
 * [рейка 4px][время 72px][юзер 90px][модель 140px][бейдж хода][реплика 1fr]
 * [токены][длительность 56px][флаги 64px].
 *
 * Та же компонента рисует и свёрнутый ход (§4): если передан `turn`, в колонке
 * бейджа появляются шеврон и «⧉ N req», а токены/длительность/рейка берутся из
 * агрегатов хода вместо ведущей записи. Метод здесь не показывается — он
 * остался только в шапке деталей (§5).
 */

type RailKind = "ok" | "warn" | "err" | "info";

const RAIL_CLS: Record<RailKind, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  err: "bg-err",
  info: "bg-info",
};

const STATUS_TXT: Record<RailKind, string> = {
  ok: "text-ok",
  warn: "text-warn",
  err: "text-err",
  info: "text-info",
};

function railKind(status?: number): RailKind {
  if (status == null) return "info";
  if (status >= 500) return "err";
  if (status >= 400) return "warn";
  if (status >= 300) return "info";
  if (status >= 200) return "ok";
  return "info";
}

/** Агрегаты свёрнутого хода; собирает RequestFeed из Turn (§4). */
export interface TurnInfo {
  /** Обращений к модели: реплика + шаги цикла. */
  calls: number;
  /** Шаги со статусом ≥400. */
  errors: number;
  /** Худший статус шагов (worstStatus из lib/turns). */
  status?: number;
  /** Хотя бы один шаг в полёте: рейка пульсирует, длительность «—». */
  inFlight?: boolean;
  promptTokens: number;
  evalTokens: number;
  durationMs?: number;
}

interface Props {
  e: LogEntry;
  selected?: boolean;
  onClick?: () => void;
  /** Задан → строка играет роль свёрнутого хода: шеврон, бейдж, агрегаты. */
  turn?: TurnInfo;
  /** Ход развёрнут (шеврон повернут; имеет смысл только вместе с turn). */
  expanded?: boolean;
  /** Выбран дочерний шаг — родитель подсвечен слабее (bg-accent/5, §4). */
  childSelected?: boolean;
}

function RowInner({ e, selected, onClick, turn, expanded, childSelected }: Props) {
  const sel = !!selected;
  const base = sel ? "text-text-primary" : "text-text-secondary";
  const kind = railKind(turn ? turn.status : e.status);
  const pulse = !!(e.in_flight || turn?.inFlight);
  const media = uniqueMedia(e.media);
  const calls = turn?.calls ?? 1;
  const grouped = !!turn && calls > 1;

  // Реплика человека — всегда первый абзац user_prompt: бэкенд уже вырезал
  // системный промпт и определения инструментов; request_body сюда не
  // подставляется никогда (§3.6).
  const firstLine = e.user_prompt?.trim().split("\n", 1)[0] ?? "";
  // Синтетический шаг цикла: новый бэкенд ставит флаг synthetic, в старых
  // логах ориентируемся на is_tool_step без реплики.
  const synthetic = e.synthetic || (!e.user_prompt && !!e.is_tool_step);
  const inTok = turn ? turn.promptTokens : e.metrics?.prompt_tokens;
  const outTok = turn ? turn.evalTokens : e.metrics?.eval_tokens;
  const hasTok = inTok != null || outTok != null;

  return (
    <div
      onClick={onClick}
      className={clsx(
        "relative grid h-12 cursor-pointer grid-cols-[5px_88px_120px_minmax(0,180px)_auto_minmax(0,1fr)_auto_72px_72px] items-center gap-3 border-b border-border-subtle pr-4 transition-colors animate-rowIn",
        sel ? "bg-accent/10" : childSelected ? "bg-accent/5" : "hover:bg-bg-raised",
      )}
    >
      {/* Рейка статуса на всю высоту; у выбранной строки удваивается до 6px
          (2px accent-вставка перед ней, §3). */}
      <span
        className={clsx(
          "relative z-[1] h-full w-[4px]",
          RAIL_CLS[kind],
          pulse && "animate-pulse",
        )}
      />
      {sel && <span className="absolute inset-y-0 left-[4px] w-[2px] bg-accent" />}

      <span className={clsx("truncate font-mono text-[14px] tabular-nums", base)}>
        {fmtClock(e.ts)}
      </span>

      <UserChip e={e} />

      {/* Модель — просто моно-текст без плашки (§3.4). */}
      <span className={clsx("truncate font-mono text-[12.5px]", base)} title={e.model ?? undefined}>
        {e.model || ""}
      </span>

      {/* Шеврон + бейдж хода — только у сгруппированных строк (§4). */}
      <span className="flex min-w-0 items-center gap-1">
        {grouped && (
          <>
            <ChevronRight
              size={12}
              className={clsx("shrink-0 text-text-muted", expanded && "rotate-90 animate-spin90")}
            />
            <span
              className={clsx(
                "shrink-0 whitespace-nowrap rounded border bg-bg-overlay px-1.5 font-mono text-[11px] leading-[18px] text-text-secondary",
                turn!.errors > 0 ? "border-err/50" : "border-border",
              )}
              title={
                turn!.errors > 0
                  ? `${turn!.errors} из ${calls} с ошибками`
                  : "Обращений к модели в этом ходе"
              }
            >
              ⧉ {calls} req
            </span>
          </>
        )}
      </span>

      {/* Реплика (первая строка user_prompt) / путь / синтетический шаг. */}
      <span className="min-w-0 truncate text-[14px] text-text-primary" title={firstLine || e.path}>
        {firstLine ? (
          firstLine
        ) : synthetic ? (
          <span className="text-text-muted">⟳ tool loop step</span>
        ) : (
          <span
            className={clsx(
              "font-mono text-[12px]",
              e.private ? "text-text-muted" : "text-text-secondary",
            )}
          >
            {e.path}
          </span>
        )}
      </span>

      <span className={clsx("truncate text-right font-mono text-[14px] tabular-nums", base)}>
        {hasTok ? `${fmtTok(inTok)}→${fmtTok(outTok)}` : ""}
      </span>

      <span className={clsx("text-right font-mono text-[14px] tabular-nums", base)}>
        {pulse ? "—" : turn ? fmtDurLong(turn.durationMs) : fmtDur(e.duration_ms)}
      </span>

      {/* Флаги: «···» в полёте (§3), ≈ стрим, вложения, приватность. */}
      <span className="flex items-center justify-end gap-2 overflow-hidden">
        {pulse && !e.stream && (
          <span className="shrink-0 font-mono text-[11px] text-info">···</span>
        )}
        {e.stream && (
          <span className="shrink-0 font-mono text-[11px] text-info" title="stream">
            ≈
          </span>
        )}
        {media.length > 0 && (
          <span
            className={clsx("flex shrink-0 items-center gap-0.5 font-mono text-[11px]", base)}
            title={"Вложения: " + media.map((m) => m.name || m.mime || m.kind).join(", ")}
          >
            <Paperclip size={11} />
            {media.length}
          </span>
        )}
        {e.private && (
          <span
            className="shrink-0 text-text-muted"
            title="Приватный ключ: содержимое запроса и ответа не сохраняется"
          >
            <EyeOff size={11} />
          </span>
        )}
      </span>
    </div>
  );
}

/** Плашка пользователя: имя ключа (или адрес), «~» при опознании по IP (§3.3). */
function UserChip({ e }: { e: LogEntry }) {
  const byIp = e.identity_source === "ip";
  const name = e.user_name || e.client_ip;
  if (!name) return <span />;
  return (
    <span
      className="flex min-w-0 items-center"
      title={
        byIp
          ? `${e.client_ip} — опознан по адресу`
          : e.user_name
            ? `${e.client_ip}${e.key_id ? " · ключ " + e.key_id : ""}`
            : undefined
      }
    >
      <span className="max-w-full truncate rounded border border-border bg-bg-overlay px-1.5 text-[11px] font-medium leading-[18px] text-text-primary">
        {name}
        {byIp && <span className="text-text-muted"> ~</span>}
      </span>
    </span>
  );
}

interface ChildProps {
  e: LogEntry;
  /** Подпись шага: toolNameFor / «финальный ответ» / «шаг N» (§4). */
  label: string;
  selected?: boolean;
  onClick?: () => void;
}

/** Дочерний шаг развёрнутого хода: 28px, pl-10, без юзера и модели (§4). */
function ChildRowInner({ e, label, selected, onClick }: ChildProps) {
  const kind = railKind(e.status);
  return (
    <div
      onClick={onClick}
      className={clsx(
        "relative grid h-7 cursor-pointer grid-cols-[2px_72px_minmax(0,1fr)_36px_auto_56px_20px] items-center gap-2 border-b border-border-subtle pl-10 pr-3 transition-colors animate-rowIn",
        selected ? "bg-accent/10" : "hover:bg-bg-raised",
      )}
    >
      <span
        className={clsx(
          "relative z-[1] h-full w-[2px]",
          RAIL_CLS[kind],
          e.in_flight && "animate-pulse",
        )}
      />
      {selected && <span className="absolute inset-y-0 left-[2px] w-[2px] bg-accent" />}

      <span className="truncate font-mono text-[11px] tabular-nums text-text-secondary">
        {fmtClock(e.ts)}
      </span>

      <span className="truncate font-mono text-[12px] text-text-primary" title={label}>
        {label}
      </span>

      <span
        className={clsx(
          "text-right font-mono text-[11px] tabular-nums",
          e.in_flight ? "text-info" : STATUS_TXT[kind],
        )}
      >
        {e.in_flight ? "···" : (e.status ?? "—")}
      </span>

      <span className="truncate text-right font-mono text-[11px] tabular-nums text-text-secondary">
        {e.metrics?.prompt_tokens != null || e.metrics?.eval_tokens != null
          ? `${fmtTok(e.metrics?.prompt_tokens)}→${fmtTok(e.metrics?.eval_tokens)}`
          : ""}
      </span>

      <span className="text-right font-mono text-[11px] tabular-nums text-text-secondary">
        {e.in_flight ? "—" : fmtDur(e.duration_ms)}
      </span>

      <span className="text-right font-mono text-[11px] text-info">{e.stream ? "≈" : ""}</span>
    </div>
  );
}

export const RequestRow = memo(RowInner);
export const ChildRow = memo(ChildRowInner);
