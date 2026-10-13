import { useMemo } from "react";
import { Virtuoso } from "react-virtuoso";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowUp, Inbox } from "lucide-react";
import { useStore } from "../store";
import { matchesEntry } from "../lib/format";
import { groupTurns, turnCalls } from "../lib/turns";
import { RequestRow } from "./RequestRow";

export function RequestFeed() {
  const entries = useStore((s) => s.entries);
  const filter = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const model = useStore((s) => s.model);
  const selectedId = useStore((s) => s.selectedId);
  const recent = useStore((s) => s.recent);
  const paused = useStore((s) => s.paused);
  const pending = useStore((s) => s.pending);
  const select = useStore((s) => s.select);
  const flushPending = useStore((s) => s.flushPending);

  // Фильтруем по записям, а группируем после: иначе ход исчезал бы целиком
  // из-за того, что один его шаг не подошёл под фильтр.
  const list = useMemo(
    () =>
      groupTurns(
        entries.filter(
          (e) => (!model || e.model === model) && matchesEntry(e, filter, query),
        ),
      ),
    [entries, filter, query, model],
  );

  return (
    <section className="glass flex min-h-0 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-white/[0.07] px-4 py-3 text-xs font-semibold text-white/55">
        Поток запросов
        <span className="ml-auto font-mono text-white/30">{list.length}</span>
      </div>

      <div className="relative min-h-0 flex-1">
        <AnimatePresence>
          {paused && pending.length > 0 && (
            <motion.button
              initial={{ y: -16, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -16, opacity: 0 }}
              onClick={flushPending}
              className="absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-brand-grad px-4 py-1.5 text-xs font-semibold text-white shadow-glow"
            >
              <ArrowUp size={13} /> {pending.length} новых
            </motion.button>
          )}
        </AnimatePresence>

        {list.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center text-sm text-white/35">
            <Inbox size={34} className="opacity-40" />
            <div className="whitespace-pre-line">
              {entries.length
                ? "Ничего не найдено по фильтру"
                : "Ожидание трафика…\nНаправьте клиентов на этот сервис."}
            </div>
          </div>
        ) : (
          <Virtuoso
            data={list}
            className="h-full"
            itemContent={(_i, t) => (
              <RequestRow
                e={t.lead}
                calls={turnCalls(t)}
                promptTokens={t.promptTokens || undefined}
                evalTokens={t.evalTokens || undefined}
                selected={selectedId === t.lead.id}
                recent={recent.has(t.lead.id)}
                onClick={() => select(t.lead.id)}
              />
            )}
          />
        )}
      </div>
    </section>
  );
}
