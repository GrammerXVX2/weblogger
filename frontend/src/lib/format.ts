export const fmtTime = (ts: number): string => {
  const d = new Date(ts * 1000);
  return (
    d.toLocaleTimeString("ru-RU", { hour12: false }) +
    "." +
    String(d.getMilliseconds()).padStart(3, "0")
  );
};

export const fmtClock = (ts: number): string =>
  new Date(ts * 1000).toLocaleTimeString("ru-RU", { hour12: false });

export const fmtDur = (ms?: number | null): string => {
  if (ms == null) return "—";
  return ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : Math.round(ms) + "ms";
};

/** Длинная длительность свёрнутого хода (§4): «1м12с» для ≥60s, иначе fmtDur. */
export const fmtDurLong = (ms?: number | null): string => {
  if (ms == null) return "—";
  const total = Math.round(ms / 1000);
  if (total < 60) return fmtDur(ms);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}м${String(s).padStart(2, "0")}с`;
};

/** Токены (§3): <1000 как есть, ≥1000 — «12.4k», пропущенная сторона — «—». */
export const fmtTok = (n?: number | null): string => {
  if (n == null) return "—";
  if (n < 1000) return String(n);
  const k = n / 1000;
  return (k >= 100 ? String(Math.round(k)) : k.toFixed(1)) + "k";
};

export const fmtBytes = (b?: number | null): string => {
  if (b == null) return "—";
  if (b >= 1048576) return (b / 1048576).toFixed(1) + " MB";
  if (b >= 1024) return (b / 1024).toFixed(1) + " KB";
  return b + " B";
};

export const fmtNum = (n?: number): string => (n ?? 0).toLocaleString("ru-RU");

export const methodColor = (m?: string): string =>
  (
    ({
      GET: "#22d3ee",
      POST: "#34d399",
      PUT: "#fbbf24",
      PATCH: "#fbbf24",
      DELETE: "#f87171",
    }) as Record<string, string>
  )[m ?? ""] ?? "#a78bfa";

export const statusColor = (s?: number): string => {
  if (s == null) return "#9aa3b2";
  if (s >= 500) return "#f87171";
  if (s >= 400) return "#fbbf24";
  if (s >= 300) return "#38bdf8";
  if (s >= 200) return "#34d399";
  return "#9aa3b2";
};

export const matchesEntry = (
  e: { status?: number; path: string; method: string; client_ip: string; model?: string | null; request_body?: string; response_body?: string },
  filter: "all" | "2" | "4" | "5",
  query: string,
): boolean => {
  if (filter !== "all") {
    const s = e.status ?? 0;
    if (filter === "2" && !(s >= 200 && s < 300)) return false;
    if (filter === "4" && !(s >= 400 && s < 500)) return false;
    if (filter === "5" && !(s >= 500)) return false;
  }
  if (query) {
    const q = query.toLowerCase();
    const hay = (
      e.path +
      " " +
      (e.method ?? "") +
      " " +
      (e.client_ip ?? "") +
      " " +
      (e.model ?? "") +
      " " +
      (e.request_body ?? "") +
      " " +
      (e.response_body ?? "")
    ).toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
};
