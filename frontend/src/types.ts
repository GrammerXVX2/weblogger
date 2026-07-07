export interface Metrics {
  prompt_tokens?: number;
  eval_tokens?: number;
  tokens_per_sec?: number;
  total_duration_ms?: number;
  done_reason?: string;
  streamed?: boolean;
  assembled_text?: string;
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

export type StatusFilter = "all" | "2" | "4" | "5";

export interface InitMsg {
  type: "init";
  entries: LogEntry[];
  config: Config;
  stats: Stats;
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
export type ServerMsg = InitMsg | BatchMsg | ConfigMsg;
