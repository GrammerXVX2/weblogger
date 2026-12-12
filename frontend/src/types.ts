export interface Metrics {
  prompt_tokens?: number;
  eval_tokens?: number;
  tokens_per_sec?: number;
  total_duration_ms?: number;
  done_reason?: string;
  streamed?: boolean;
  assembled_text?: string;
  /** Событий SSE в потоке — видно, что поток действительно разобран. */
  stream_events?: number;
  /** Объём размышлений модели: в ответ не входит, но объясняет расход. */
  thinking_chars?: number;
}

export type MediaKind = "image" | "audio" | "video" | "pdf" | "text" | "file";

/** Вложение, вынутое из тела запроса: картинка, документ, аудио или видео. */
export interface MediaItem {
  /** Хеш содержимого; файл отдаётся по {base}/api/media/{id}. Нет — не сохранён. */
  id?: string;
  kind: MediaKind;
  mime?: string;
  size?: number;
  name?: string;
  /** Где нашлось: openai.image_url, anthropic.document, ollama.images, multipart… */
  source: string;
  stored: boolean;
  /** Почему не сохранён (например, больше лимита на файл). */
  reason?: string;
  /** Клиент прислал ссылку на внешний ресурс, а не сам файл. */
  remote?: boolean;
  url?: string;
  message_index?: number;
  role?: string;
  /** Вложено в последнюю реплику человека. */
  in_prompt?: boolean;
  /** Пришло результатом вызова инструмента. */
  from_tool?: boolean;
  /** Сколько раз встретилось в этом запросе. */
  repeats?: number;
}

export interface LogEntry {
  id: number;
  ts: number;
  client_ip: string;
  client_port?: number | null;
  forwarded_for?: string | null;
  method: string;
  path: string;
  query?: string;
  user_agent?: string;
  request_content_type?: string;
  request_bytes?: number;
  request_truncated?: boolean;
  request_body?: string;
  response_content_type?: string;
  response_bytes?: number;
  response_truncated?: boolean;
  response_body?: string;
  model?: string | null;
  status?: number;
  duration_ms?: number;
  ttfb_ms?: number;
  stream?: boolean;
  metrics?: Metrics;
  error?: string;

  /** Реплика человека, вынутая из тела до обрезки — без системного промпта,
   *  определений инструментов и истории, которые шлёт ZCode. */
  user_prompt?: string;
  /** Сессия ZCode (metadata.user_id.session_id) либо заголовок. */
  session_id?: string;
  /** Явный идентификатор хода, если клиент его прислал. */
  turn_id?: string;
  /** Запрос — продолжение цикла инструментов, а не новая реплика человека. */
  is_tool_step?: boolean;
  /** Синтетический шаг цикла (бэкенд помечает запросы без реплики человека). */
  synthetic?: boolean;
  /** Ключ хода: у всех шагов одного цикла он общий. */
  turn_key?: string;
  /** Этим запросом ход начался. */
  turn_started?: boolean;
  messages_count?: number;
  tools_count?: number;
  tool_results_count?: number;
  system_chars?: number;

  /** Имя владельца ключа (из note в lite-proxy). */
  user_name?: string;
  user_product?: string;
  key_id?: string;
  /** Как опознан: по ключу или по выученной привязке адреса. */
  identity_source?: "key" | "ip" | "";
  /** Запрос принят, ответ ещё идёт. Запись дополнится по завершении. */
  in_flight?: boolean;
  /** Приватный ключ: содержимое запроса и ответа не сохранялось. */
  private?: boolean;
  /** Вложения запроса; в request_body на их месте стоят короткие метки. */
  media?: MediaItem[];
}

/** Ход человека: первая запись плюс шаги цикла инструментов. */
export interface Turn {
  key: string;
  lead: LogEntry;
  steps: LogEntry[];
  promptTokens: number;
  evalTokens: number;
  durationMs: number;
  errors: number;
}

export interface Stats {
  total: number;
  errors: number;
  buffered: number;
  subscribers?: number;
  uptime_s?: number;
  flush_interval_ms?: number;
}

export interface Config {
  flush_interval_ms: number;
  buffer_size: number;
  max_body_kb: number;
  upstream: string;
}

/** Очередь самого движка модели (sglang /v1/loads или Prometheus /metrics). */
export interface EngineLoad {
  name: string;
  url?: string;
  /** Реальное имя модели (есть в /metrics) — для связи с фильтром логов. */
  model?: string;
  /** Запросов считается прямо сейчас. */
  running?: number;
  /** Придержано движком — это и есть его внутренняя очередь. */
  waiting?: number;
  tokens?: number;
  pending_tokens?: number;
  ranks?: number;
  ts?: number;
  error?: string;
}

export type StatusFilter = "all" | "2" | "4" | "5";

export interface InitMsg {
  type: "init";
  entries: LogEntry[];
  config: Config;
  stats: Stats;
  load?: EngineLoad[];
}
export interface LoadMsg {
  type: "load";
  load: EngineLoad[];
}
export interface BatchMsg {
  type: "batch";
  entries: LogEntry[];
  stats: Stats;
}
export interface ConfigMsg {
  type: "config";
  config: Config;
}
export type ServerMsg = InitMsg | BatchMsg | ConfigMsg | LoadMsg;
