import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { AlertTriangle, Check, Copy, FileText } from "lucide-react";
import type { LogEntry, MediaItem } from "../types";
import { fmtClock, fmtDur, statusColor } from "../lib/format";
import { MediaGallery, mediaSrc, uniqueMedia } from "./MediaGallery";

/**
 * Вкладка Conversation: одна связная прочитка обмена — реплика человека,
 * размышления, ответ (живой при стриме) и таймлайн шагов хода.
 */

/** Вставка в буфер обмена; на http-адресе clipboard нет — запасной путь через textarea. */
export async function copyText(text: string): Promise<void> {
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* упадём в запасной путь ниже */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  } catch {
    /* молча: копирование — удобство, не повод ронять панель */
  }
}

/** Иконка копирования 20px, видна при наведении на блок. */
function IconCopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      disabled={!text}
      title="Копировать"
      onClick={async () => {
        await copyText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      className={
        "absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded " +
        "border border-border bg-bg-overlay text-muted opacity-0 transition hover:text-primary " +
        "focus-visible:opacity-100 group-hover:opacity-100 disabled:hidden"
      }
    >
      {done ? <Check size={11} className="text-ok" /> : <Copy size={11} />}
    </button>
  );
}

const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-muted";

/** Проза: реплика человека или ответ ассистента (Inter 12.5px). */
function ProseBlock({ text }: { text: string }) {
  return (
    <div className="group relative">
      <div className="whitespace-pre-wrap break-words font-sans text-[14px] leading-[1.6] text-primary">
        {text}
      </div>
      <IconCopyBtn text={text} />
    </div>
  );
}

/** Сырой неразобранный ответ — моно, как в Raw SSE. */
function MonoBlock({ text }: { text: string }) {
  return (
    <div className="group relative">
      <pre className="m-0 max-h-[40vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-bg-inset p-3.5 font-mono text-[13px] leading-[1.5] text-secondary">
        {text}
      </pre>
      <IconCopyBtn text={text} />
    </div>
  );
}

/** Полоса ожидания первого текста стрима: тонкая, пульсирует (единственный разрешённый loop). */
function IndeterminateBar() {
  return (
    <div className="h-0.5 w-full overflow-hidden rounded-sm bg-border-subtle" title="Ответ формируется…">
      <div className="h-full w-1/3 animate-pulse bg-accent" />
    </div>
  );
}

const fmtK = (n: number): string =>
  n >= 1000 ? `${(Math.round(n / 100) / 10).toString().replace(/\.0$/, "")}k` : String(n);

interface ParsedBody {
  text: string;
  tools: { name: string; args: string }[];
  thinking: string;
}

function summarizeArgs(args: unknown): string {
  if (args == null) return "";
  let s: string;
  if (typeof args === "string") s = args;
  else {
    try {
      s = JSON.stringify(args);
    } catch {
      return "";
    }
  }
  return s.length > 96 ? s.slice(0, 96) + "…" : s;
}

/** Разобрать response_body: текст, вызовы инструментов, размышления. null — не JSON. */
function parseBody(raw: string | undefined): ParsedBody | null {
  if (!raw) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (obj == null || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  const texts: string[] = [];
  const tools: { name: string; args: string }[] = [];
  let thinking = "";

  const collectBlocks = (content: unknown) => {
    if (typeof content === "string") {
      if (content) texts.push(content);
      return;
    }
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (b == null || typeof b !== "object") continue;
      const block = b as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
      else if (block.type === "thinking" && typeof block.thinking === "string") thinking += block.thinking;
      else if (block.type === "tool_use" && typeof block.name === "string")
        tools.push({ name: block.name, args: summarizeArgs(block.input) });
    }
  };

  // Anthropic: content сверху; OpenAI-совместимые с blocks внутри message — ниже.
  collectBlocks(o.content);

  // OpenAI: choices[0].message
  const choices = o.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const msg = (choices[0] as Record<string, unknown>).message;
    if (msg && typeof msg === "object") {
      const m = msg as Record<string, unknown>;
      collectBlocks(m.content);
      if (typeof m.reasoning_content === "string") thinking += m.reasoning_content;
      const calls = m.tool_calls;
      if (Array.isArray(calls)) {
        for (const c of calls) {
          const fn = (c as Record<string, unknown> | undefined)?.function;
          if (fn && typeof fn === "object" && typeof (fn as Record<string, unknown>).name === "string") {
            const f = fn as Record<string, unknown>;
            tools.push({ name: f.name as string, args: summarizeArgs(f.arguments) });
          }
        }
      }
    }
  }

  // Ollama: message.content / response
  const om = o.message;
  if (om && typeof om === "object" && typeof (om as Record<string, unknown>).content === "string")
    texts.push((om as Record<string, unknown>).content as string);
  if (typeof o.response === "string" && o.response) texts.push(o.response);

  const text = texts.join("\n");
  if (!text && !tools.length && !thinking) return null;
  return { text, tools, thinking };
}

/** Имя первого вызова инструмента в ответе шага — что этот шаг решил сделать. */
function firstToolName(raw: string | undefined): string | null {
  if (!raw) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (o == null || typeof o !== "object") return null;
  const obj = o as Record<string, unknown>;
  if (Array.isArray(obj.content)) {
    for (const b of obj.content) {
      if (b && typeof b === "object" && (b as Record<string, unknown>).type === "tool_use")
        return ((b as Record<string, unknown>).name as string) ?? null;
    }
  }
  const choices = obj.choices;
  if (Array.isArray(choices) && choices[0]) {
    const call = (choices[0] as Record<string, unknown>)?.message as Record<string, unknown> | undefined;
    const calls = call?.tool_calls;
    if (Array.isArray(calls) && calls[0]) {
      const fn = (calls[0] as Record<string, unknown>).function as Record<string, unknown> | undefined;
      if (fn && typeof fn.name === "string") return fn.name;
    }
  }
  return null;
}

/** Список tools[*] из request_body (без lib/turns.ts — помощник локальный). */
function requestToolNames(raw: string | undefined): string[] {
  if (!raw) return [];
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return [];
  }
  const tools = (o as Record<string, unknown>)?.tools;
  if (!Array.isArray(tools)) return [];
  const out: string[] = [];
  for (const t of tools) {
    if (t == null || typeof t !== "object") continue;
    const fn = (t as Record<string, unknown>).function as Record<string, unknown> | undefined;
    const n = fn?.name ?? (t as Record<string, unknown>).name;
    if (typeof n === "string" && n) out.push(n);
  }
  return out;
}

/** Подпись шага хода: реплика / tool:<имя> / финальный ответ / шаг N. */
function stepLabel(step: LogEntry, lead: LogEntry, index: number): string {
  if (step.turn_started || (step.user_prompt && !step.is_tool_step)) return "реплика";
  const call = firstToolName(step.response_body);
  if (call) return `tool:${call}`;
  const parsed = parseBody(step.response_body);
  if (parsed && parsed.text && !parsed.tools.length) return "финальный ответ";
  const known = new Set(requestToolNames(lead.request_body));
  const fresh = requestToolNames(step.request_body).find((n) => !known.has(n));
  if (fresh) return `tool:${fresh}`;
  return `шаг ${index + 1}`;
}

/** Размышления: свёрнуты по умолчанию, моно 12px. */
function Thinking({ chars, text }: { chars: number; text: string }) {
  const [open, setOpen] = useState(false);
  if (chars <= 0 && !text) return null;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 text-[11px] text-muted transition-colors hover:text-secondary"
      >
        <span className={"inline-block text-[9px] transition-transform " + (open ? "rotate-90" : "")}>▶</span>
        Размышления ({fmtK(chars || text.length)} симв.)
      </button>
      {open &&
        (text ? (
          <div className="group relative mt-1">
            <pre className="m-0 max-h-[40vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-bg-inset p-3 font-mono text-[12px] leading-[1.4] text-muted">
              {text}
            </pre>
            <IconCopyBtn text={text} />
          </div>
        ) : (
          <div className="mt-1 text-[11px] text-faint">
            Ход размышлений не сохраняется в логе — известен только объём.
          </div>
        ))}
    </div>
  );
}

/** Превью 96px для вложений из результатов инструментов. */
function Thumb({ m }: { m: MediaItem }) {
  const src = mediaSrc(m);
  if (m.kind === "image" && src) {
    return (
      <a href={src} target="_blank" rel="noreferrer noopener" title={m.name ?? "вложение из инструмента"}>
        <img
          src={src}
          alt={m.name ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="bg-checker h-24 w-24 rounded border border-border object-cover"
        />
      </a>
    );
  }
  return (
    <a
      href={src ?? "#"}
      target="_blank"
      rel="noreferrer noopener"
      title={m.name ?? "вложение из инструмента"}
      className="bg-checker flex h-24 w-24 items-center justify-center rounded border border-border text-faint"
    >
      <FileText size={18} />
    </a>
  );
}

/** Таймлайн шагов хода: одна строка 24px на запрос с общим turn_key. */
function Timeline({ e, steps, onPick }: { e: LogEntry; steps: LogEntry[]; onPick: (id: number) => void }) {
  if (steps.length <= 1) return null;
  const lead = steps.find((s) => s.turn_started) ?? steps[0];
  return (
    <div className="mt-1">
      <div className={LABEL}>Ход · {steps.length} запросов</div>
      <div className="mt-1 flex flex-col border-l border-border-subtle pl-3">
        {steps.map((s, i) => {
          const active = s.id === e.id;
          const live = !!s.in_flight && s.status == null;
          const color = live ? "#38bdf8" : statusColor(s.status);
          const toolMedia = uniqueMedia(s.media).filter((x) => x.from_tool);
          return (
            <div key={s.id} className="flex h-6 min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onPick(s.id)}
                title="Открыть этот запрос"
                className="flex min-w-0 items-center gap-2 font-mono text-[11px]"
              >
                <span className="shrink-0 text-faint">{fmtClock(s.ts)}</span>
                <span
                  className={
                    "truncate " + (active ? "text-primary" : "text-secondary transition-colors hover:text-primary")
                  }
                >
                  {stepLabel(s, lead, i)}
                </span>
                <span className="shrink-0 tabular-nums" style={{ color }}>
                  {live ? "···" : (s.status ?? "—")}
                </span>
                <span className="shrink-0 tabular-nums text-faint">{fmtDur(s.duration_ms)}</span>
              </button>
              {toolMedia.length > 0 && (
                <span className="flex shrink-0 items-center gap-1">
                  {toolMedia.map((m) => (
                    <Thumb key={m.id ?? m.url ?? `${m.source}:${m.size ?? 0}`} m={m} />
                  ))}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Conversation({
  e,
  steps,
  onPick,
  scrollRef,
}: {
  e: LogEntry;
  steps: LogEntry[];
  onPick: (id: number) => void;
  scrollRef: RefObject<HTMLDivElement>;
}) {
  const m = e.metrics ?? {};
  const parsed = useMemo(() => parseBody(e.response_body), [e.response_body]);
  const assembled = m.assembled_text;
  const parsedText = parsed?.text ?? "";
  const parsedTools = parsed?.tools ?? [];
  // Размышления из тела (thinking-блоки) объединяются с метрикой объёма —
  // они уходят в отдельный свёрнутый блок, а не в «Ассистент».
  const parsedThinking = parsed?.thinking ?? "";
  const thinkingChars = Math.max(m.thinking_chars ?? 0, parsedThinking.length);
  const hasToolOnly =
    !assembled && !parsedText && parsedTools.length > 0;
  const raw = e.response_body ?? "";
  const promptMedia = useMemo(() => uniqueMedia(e.media).filter((x) => x.in_prompt), [e.media]);

  // Что показывать в блоке «Ассистент»: собранный текст стрима → разобранные
  // блоки → сырой body (последний — только когда ответ вообще не разобрался).
  // JSON-обёртка в прочитке не показывается никогда, если тело удалось
  // разобрать: thinking-only ответы уходят в блок «Размышления».
  const bodyWasParsed = parsed !== null;
  let answer: ReactNode;
  if (assembled) answer = <ProseBlock text={assembled} />;
  else if (parsedText)
    answer = <ProseBlock text={parsedText} />;
  else if (hasToolOnly)
    answer = (
      <>
        <div className="text-[12.5px] text-muted">ответ — вызов инструмента:</div>
        {parsedTools.map((t, i) => (
          <div key={i} className="truncate font-mono text-[12px] leading-[1.6] text-secondary" title={`${t.name}(${t.args})`}>
            tool:{t.name}({t.args})
          </div>
        ))}
      </>
    );
  else if (bodyWasParsed && parsedThinking)
    answer = <div className="text-[12.5px] text-muted">текстового ответа нет — модель закончила на размышлениях (см. выше)</div>;
  else if (raw) answer = <MonoBlock text={raw} />;
  else if (e.in_flight) answer = <IndeterminateBar />;
  else answer = <div className="text-[12px] text-faint">Тело ответа пустое</div>;

  // Автопрокрутка только когда пользователь и так внизу; только в полёте.
  const atBottomRef = useRef(true);
  const answerLen = assembled ? assembled.length : parsedText.length;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !e.in_flight || !atBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [answerLen, e.in_flight, scrollRef]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollRef]);

  return (
    <div className="flex flex-col gap-4 px-4 py-4">
      {e.error && (
        <div className="flex items-start gap-2 rounded-md border border-err/30 bg-err/10 px-3 py-2.5 text-[12px] leading-relaxed text-err">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          <span className="break-words">{e.error}</span>
        </div>
      )}

      {e.private ? (
        <div className="rounded-md border border-border bg-bg-inset px-5 py-6 text-center">
          <div className="text-[13px] font-semibold text-primary">Содержимое скрыто</div>
          <div className="mx-auto mt-2 max-w-md text-[12px] leading-relaxed text-muted">
            У ключа включён приватный лог: тело запроса и ответ не сохраняются вовсе,
            поэтому показать нечего. Остаются имя, модель, токены, длительность и статус.
          </div>
        </div>
      ) : (
        <>
          <div>
            <div className={LABEL}>Вы</div>
            <div className="mt-1 flex flex-col gap-2">
              {e.user_prompt ? (
                <ProseBlock text={e.user_prompt} />
              ) : e.is_tool_step ? (
                <div className="text-[12.5px] text-muted">шаг цикла инструментов</div>
              ) : (
                promptMedia.length === 0 && <div className="text-[12.5px] text-faint">Реплика не распознана</div>
              )}
              {promptMedia.length > 0 && <MediaGallery items={promptMedia} compact />}
            </div>
          </div>

          <Thinking chars={thinkingChars} text={parsedThinking} />

          <div>
            <div className={LABEL}>Ассистент</div>
            <div className="mt-1 flex flex-col gap-2">{answer}</div>
          </div>
        </>
      )}

      <Timeline e={e} steps={steps} onPick={onPick} />
    </div>
  );
}
