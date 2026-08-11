import type { LogEntry, Turn } from "../types";

/**
 * Свернуть ленту запросов в ходы человека.
 *
 * Один ход ZCode приходит несколькими запросами: первый несёт реплику
 * человека, дальше идут шаги цикла с результатами инструментов. В ленте это
 * должна быть одна строка, иначе десяток одинаковых записей вытесняет всё
 * остальное и по логу невозможно понять, что происходило.
 *
 * Ключ хода считает сервер (turn_key) — так живая лента и перезагруженный
 * буфер группируются одинаково.
 */
export function groupTurns(entries: LogEntry[]): Turn[] {
  const byKey = new Map<string, Turn>();
  const order: string[] = [];

  for (const e of entries) {
    // Без turn_key (не-LLM вызовы, /api/embed и прочее) — каждый сам по себе.
    const key = e.turn_key ?? `single:${e.id}`;
    let turn = byKey.get(key);
    if (!turn) {
      turn = {
        key,
        lead: e,
        steps: [],
        promptTokens: 0,
        evalTokens: 0,
        durationMs: 0,
        errors: 0,
      };
      byKey.set(key, turn);
      order.push(key);
    } else {
      turn.steps.push(e);
      // Ведущей остаётся запись с репликой человека, даже если она пришла
      // позже шага цикла (лента отсортирована от новых к старым).
      if (e.turn_started || (!turn.lead.turn_started && e.user_prompt)) {
        turn.steps.push(turn.lead);
        turn.lead = e;
      }
    }
    turn.promptTokens += e.metrics?.prompt_tokens ?? 0;
    turn.evalTokens += e.metrics?.eval_tokens ?? 0;
    turn.durationMs += e.duration_ms ?? 0;
    if ((e.status ?? 0) >= 400) turn.errors += 1;
  }

  return order.map((k) => byKey.get(k)!);
}

/** Сколько всего обращений к модели стоил ход (реплика + шаги цикла). */
export function turnCalls(t: Turn): number {
  return 1 + t.steps.length;
}
