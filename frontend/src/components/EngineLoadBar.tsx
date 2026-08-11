import { useStore } from "../store";

/**
 * Очередь самого движка модели, постоянно на виду.
 *
 * У sglang своя очередь под капотом (--max-running-requests): длинный контекст
 * занимает слоты, остальные ждут. С очередью прокси она не совпадает, а в
 * логах видна только строками «#running-req / #queue-req». Числа берутся из
 * GET /get_load и обновляются по таймеру, независимо от того, идёт ли трафик.
 */
export function EngineLoadBar() {
  const load = useStore((s) => s.load);
  if (!load.length) return null;

  return (
    <div className="glass flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-white/30">
        Очередь движка
      </span>
      {load.map((l) => {
        const waiting = l.waiting ?? 0;
        const running = l.running ?? 0;
        return (
          <div key={l.name} className="flex items-center gap-2 text-[12px]">
            <span className="font-semibold text-white/75">{l.name}</span>
            {l.error ? (
              <span className="text-err/80" title={l.url}>
                нет связи · {l.error}
              </span>
            ) : (
              <>
                <span className="font-mono text-white/85" title="Считается прямо сейчас">
                  {running} в работе
                </span>
                <span
                  className={
                    "rounded-md px-1.5 py-px font-mono font-semibold " +
                    (waiting > 0
                      ? "border border-warn/40 bg-warn/[0.14] text-warn"
                      : "text-white/35")
                  }
                  title="Придержано движком — его внутренняя очередь"
                >
                  {waiting} в очереди
                </span>
                {l.tokens != null && (
                  <span className="font-mono text-white/35" title="Токенов в KV-кэше">
                    {(l.tokens / 1000).toFixed(1)}k tok
                  </span>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
