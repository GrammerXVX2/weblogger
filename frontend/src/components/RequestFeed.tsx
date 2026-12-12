import { useMemo, type ReactNode } from "react";
import { Virtuoso } from "react-virtuoso";
import { ArrowUp, Inbox, WifiOff } from "lucide-react";
import { useStore } from "../store";
import { useLocalSettings } from "../localSettings";
import { matchesEntry } from "../lib/format";
import { groupTurns, toolNameFor, turnCalls, worstStatus } from "../lib/turns";
import { ChildRow, RequestRow, type TurnInfo } from "./RequestRow";
import type { LogEntry, Turn } from "../types";

/**
 * Лента (design-v2 §2/§4/§7): над списком — 28px строка агрегатов, ниже —
 * виртуализированные ходы. Свёрнутый ход — одна 40px строка (RequestRow с
 * агрегатами), по клику выбирается ведущий запрос и ход разворачивается в
 * 28px подстроки шагов цикла.
 */

interface FeedItem {
  turn: Turn;
  /** Шаги цикла; непуст только у развёрнутого хода. */
  steps: LogEntry[];
  expanded: boolean;
}

export function RequestFeed() {
  const entries = useStore((s) => s.entries);
  const filter = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const model = useStore((s) => s.model);
  const selectedId = useStore((s) => s.selectedId);
  const paused = useStore((s) => s.paused);
  const pending = useStore((s) => s.pending);
  const stats = useStore((s) => s.stats);
  const conn = useStore((s) => s.conn);
  const select = useStore((s) => s.select);
  const flushPending = useStore((s) => s.flushPending);

  const resetFilters = useLocalSettings((s) => s.resetFilters);
  const expandedTurns = useLocalSettings((s) => s.expandedTurns);
  const toggleExpanded = useLocalSettings((s) => s.toggleExpanded);

  // Фильтруем по записям, а группируем после: иначе ход исчезал бы целиком
  // из-за того, что один его шаг не подошёл под фильтр.
  const turns = useMemo(
    () =>
      groupTurns(
        entries.filter(
          (e) => (!model || e.model === model) && matchesEntry(e, filter, query),
        ),
      ),
    [entries, filter, query, model],
  );

  // Плоский список для виртуализации: свёрнутый ход — один элемент (40px),
  // развёрнутый — заголовок плюс элементы подстрок по 28px (§4). Virtuoso
  // измеряет фактическую высоту после рендера, оценка ниже только стартовая.
  const items = useMemo<FeedItem[]>(
    () =>
      turns.map((t) => ({
        turn: t,
        steps: expandedTurns.includes(t.key) ? t.steps : [],
        expanded: expandedTurns.includes(t.key),
      })),
    [turns, expandedTurns],
  );

  const totalRequests = turns.reduce((n, t) => n + turnCalls(t), 0);
  const filteredEmpty = turns.length === 0 && entries.length > 0;
  const initialLoading = entries.length === 0 && conn === "connecting";
  const initialEmpty = entries.length === 0 && conn !== "connecting";

  // Агрегаты шапки (§2). Ср. задержку и ток/с считаем по буферу — сервер
  // этих агрегатов не присылает. В полёте записи не учитываем: они ещё ничего
  // не стоили. Ток/с делим на total_duration_ms (полное время ответа).
  const agg = useMemo(() => {
    let durSum = 0;
    let durN = 0;
    let tok = 0;
    let respS = 0;
    for (const e of entries) {
      if (e.in_flight) continue;
      if (e.duration_ms != null) {
        durSum += e.duration_ms;
        durN += 1;
      }
      tok += (e.metrics?.prompt_tokens ?? 0) + (e.metrics?.eval_tokens ?? 0);
      respS += (e.metrics?.total_duration_ms ?? e.duration_ms ?? 0) / 1000;
    }
    return {
      avgMs: durN ? Math.round(durSum / durN) : null,
      tps: respS > 0 ? tok / respS : null,
    };
  }, [entries]);

  const errPct = stats.total > 0 ? Math.round((stats.errors / stats.total) * 100) : 0;

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-base">
      {/* Оффлайн-полоска (§7): 28px под шапкой, прячется на реконнекте. */}
      {conn === "offline" && (
        <div className="flex h-7 shrink-0 items-center gap-2 border-b border-err/30 bg-err/10 px-3 text-[11px] text-err">
          <WifiOff size={12} />
          Соединение потеряно — переподключение…
        </div>
      )}

      {/* Строка агрегатов (§2): 28px, mono 11px, tabular. */}
      <div className="flex h-7 shrink-0 items-center gap-3 border-b border-border bg-bg-raised px-3 font-mono text-[11px] tabular-nums text-text-muted">
        <span
          className="cursor-default text-text-secondary"
          title={`${turns.length} ходов · ${totalRequests} запросов`}
        >
          Всего {turns.length}
        </span>
        <span>·</span>
        <span className={stats.errors > 0 ? "text-err" : undefined}>
          Ошибки {stats.errors} ({errPct}%)
        </span>
        <span>·</span>
        <span>Ср. задержка {agg.avgMs != null ? agg.avgMs + "ms" : "—"}</span>
        <span>·</span>
        <span>ток/с {agg.tps != null ? agg.tps.toFixed(1) : "—"}</span>
        <span>·</span>
        <span>в буфере {stats.buffered}</span>
        {paused && pending.length > 0 && (
          <button
            onClick={flushPending}
            className="ml-auto flex items-center gap-1 rounded border border-warn/40 bg-bg-overlay px-1.5 leading-[18px] text-warn hover:bg-warn/10"
            title="Показать накопленное"
          >
            <ArrowUp size={11} /> +{pending.length} новых
          </button>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        {initialLoading ? (
          <SkeletonRows />
        ) : filteredEmpty ? (
          <EmptyState>
            <div>Ничего не найдено по фильтру</div>
            <button
              onClick={resetFilters}
              className="mt-1 rounded border border-border bg-bg-overlay px-2 py-1 text-[12px] text-text-secondary hover:text-text-primary"
            >
              Сбросить фильтры
            </button>
          </EmptyState>
        ) : initialEmpty ? (
          <EmptyState>
            <div>Ожидание трафика…</div>
            <div className="text-text-faint">Направьте клиентов на этот сервис</div>
          </EmptyState>
        ) : (
          <Virtuoso
            data={items}
            className="h-full"
            defaultItemHeight={48}
            itemContent={(_, item) => {
              const t = item.turn;
              const info: TurnInfo = {
                calls: turnCalls(t),
                errors: t.errors,
                status: worstStatus(t),
                inFlight: [t.lead, ...t.steps].some((e) => e.in_flight),
                promptTokens: t.promptTokens,
                evalTokens: t.evalTokens,
                durationMs: t.durationMs || undefined,
              };
              return (
                <div>
                  <RequestRow
                    e={t.lead}
                    turn={info}
                    expanded={item.expanded}
                    selected={selectedId === t.lead.id}
                    childSelected={item.steps.some((s) => s.id === selectedId)}
                    onClick={() => {
                      // Клик по ходу: выбрать ведущий запрос и развернуть (§4).
                      select(t.lead.id);
                      toggleExpanded(t.key);
                    }}
                  />
                  {item.steps.map((s, i) => (
                    <ChildRow
                      key={s.id}
                      e={s}
                      label={toolNameFor(s, t.lead, i)}
                      selected={selectedId === s.id}
                      onClick={() => select(s.id)}
                    />
                  ))}
                </div>
              );
            }}
          />
        )}
      </div>
    </section>
  );
}

/** 8 скелетных строк 40px на время первого подключения (§7). */
function SkeletonRows() {
  return (
    <div>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="h-10 animate-pulse border-b border-border-subtle bg-bg-raised" />
      ))}
    </div>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-8 text-center text-[12px] text-text-muted">
      <Inbox size={28} className="mb-2 text-text-faint" />
      {children}
    </div>
  );
}
