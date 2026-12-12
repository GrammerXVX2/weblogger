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

/**
 * Худший статус хода для цветной рейки свёрнутой строки (§4):
 * 5xx > 4xx > «в полёте» (info) > 2xx.
 */
export function worstStatus(t: Turn): number | undefined {
  const entries = [t.lead, ...t.steps];
  const present = entries.filter((e) => e.status != null).map((e) => e.status!);
  // Часть шагов ещё не завершилась (статуса нет): рейка должна показывать
  // «живой» info-цвет, если только среди завершённых уже нет ошибки.
  if (present.length < entries.length && present.every((s) => s < 400)) return 300;
  if (!present.length) return undefined;
  return Math.max(...present);
}

/**
 * Подпись шага цикла в развёрнутом ходе (§4): имя нового инструмента — первое
 * tools[*].function.name, которого не было в списке ведущего запроса.
 * Финальный шаг (инструментов больше не вызывают) — «финальный ответ»,
 * иначе — «шаг N».
 */
export function toolNameFor(step: LogEntry, lead: LogEntry, index: number): string {
  const known = new Set(toolNames(extractRequest(lead)));
  const fresh = toolNames(extractRequest(step)).find((n) => !known.has(n));
  if (fresh) return `tool:${fresh}`;

  // Новый инструмент не объявлен. Если в теле нет tool_calls и не пришло
  // результатов инструментов — модель отвечает текстом: это финал хода.
  const body = extractRequest(step) as { tool_calls?: unknown } | null;
  const hasToolCalls = body != null && typeof body === "object" && "tool_calls" in body;
  if (!hasToolCalls && !step.tool_results_count) return "финальный ответ";
  return `шаг ${index + 1}`;
}

/** request_body может отсутствовать (приватный ключ, вытеснен из буфера). */
function extractRequest(e: LogEntry): unknown {
  if (!e.request_body) return null;
  try {
    return JSON.parse(e.request_body);
  } catch {
    return null;
  }
}

function toolNames(body: unknown): string[] {
  const tools = (body as { tools?: Array<{ function?: { name?: string } }> } | null)?.tools;
  if (!Array.isArray(tools)) return [];
  const out: string[] = [];
  for (const t of tools) {
    const n = t?.function?.name;
    if (typeof n === "string" && n) out.push(n);
  }
  return out;
}
