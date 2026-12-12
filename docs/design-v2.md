# WebLogger v2 — Design Specification

This document is the implementation contract for the v2 redesign. Four developer-agents work in
parallel branches: (A) tokens+layout shell, (B) feed rows + turn grouping, (C) detail panel,
(D) controls/store. Every decision below is final; do not propose alternatives. The interface
language of the UI stays Russian (existing strings are reused where given).

---

## 1. Design language

Reference-grade observability tool: Grafana/Datadog information density with Linear's restraint.
Dark, flat, quiet. Data is the only thing allowed to be loud — every number, id, model name,
latency and token count renders in JetBrains Mono; UI labels in Inter. No glow, no glassmorphism,
no gradients, no big radii, no emoji. Structure comes from 1px borders and background-layer
stepping, not shadows or blur. Color is semantic only: status, identity chips, selection. When in
doubt, subtract.

### Tokens (Tailwind `theme.extend.colors`)

```js
// Background layers — lighter = more surface. NEVER pure white/black text.
bg:      { base:"#0b0d11", raised:"#11141a", overlay:"#161a22", inset:"#0d1015" }
border:  { subtle:"#1d222c", DEFAULT:"#262c38", strong:"#343c4c" }
text:    { primary:"#dfe3ea", secondary:"#9aa3b2", muted:"#6b7280", faint:"#4b5563" }
ok:      "#4ade80"   // 2xx
warn:    "#fbbf24"   // 4xx
err:     "#f87171"   // 5xx / error field
info:    "#38bdf8"   // 3xx, streaming indicator
accent:  "#818cf8"   // selection, active tab underline, focus ring — the ONLY decorative hue
```

DELETE from config: `ink`, `cyan2`, `accent.soft/glow`, `boxShadow.glow/card`, `brand-grad`,
keyframes `slidein/flash/shimmer`. Framer-motion is removed from the project entirely
(`npm rm framer-motion`); the only animations left are Tailwind `animate-pulse` (in-flight dot)
and the two keyframes below, both ≤200ms.

```js
keyframes: { rowIn: {"from":{opacity:"0"}} , spin90:{"to":{transform:"rotate(90deg)"}} }
animation: { rowIn: "rowIn .15s ease-out", spin90: "spin90 .2s ease-out" }
```

### Typography

- Inter — chrome: labels, buttons, tab names, empty states. Weights 400/500/600 only.
- JetBrains Mono — ALL data values: time, tokens, duration, status, model names, ids, paths,
  IP, JSON, prompts inside code blocks. `tabular-nums` on every numeric cell. Sizes: 11px
  (chips/meta), 12px (data in rows), 12.5px (body text in detail), 13px (row prompt text),
  14px semibold (panel header). No text below 11px. Line-height 1.5 for prose, 1.4 for data.

### Spacing / density

- Feed row height: exactly 40px (single line, `truncate`). Detail panel rows 32px. Control
  heights 28px. Top bar height 44px. Base spacing unit 4px; inside-feed vertical padding 0 —
  rows are separated by `border-b border-border-subtle` only.
- Radius scale: `rounded` (4px) for inputs/chips, `rounded-md` (6px) for panels/buttons.
  Nothing larger. Shadows: none anywhere. `body { background: var(--bg-base); }` — the three
  radial-gradient blobs in `index.css` are deleted.
- Index.css: `.glass`/`.glass-soft` deleted; add utility `.panel { @apply rounded-md border border-border bg-bg-raised; }`.
  Scrollbars: 8px, thumb `bg-border`, no border-radius games (keep existing rule, restyle only).

---

## 2. Layout

Three zones. The left rail is DROPPED — with one feed and one detail view there is no second
navigation level to justify permanent chrome; all controls live in the top bar (justification:
5–10 users, one screen, zero navigation depth — a rail would spend 200px on nothing).

```
viewport (h-screen, flex-col, no page scroll)
┌──────────────────────────────────────────────────────────────────────────────┐
│ TOP BAR h-11 border-b border-border bg-bg-raised                             │
│ [WebLogger∙liteProxy] [●conn] [search───────────] [2xx 4xx 5xx] [model ▾]   │
│                                       [throttle] [⏸ live] [clear]   412 r/min│
├───────────────────────────────────────────────┬──────────────────────────────┤
│ FEED  flex-1 min-w-0                          │ DETAIL  w-[clamp(380px,38%,) │
│ (virtualized, bg-bg-base)                     │ 560px] border-l border-border│
│ ┌ turn row (40px) ─────────────────────────┐  │ bg-bg-raised                 │
│ │ ● 12:03:11 nick gpt-x ⧉5  prompt text…   │  │ [Conversation][Raw SSE][Met] │
│ └──────────────────────────────────────────┘  │  (resizable via 4px drag     │
│   ┆ ● 12:03:14 · tool:read_file 200 1.2s      │   handle, 320–720px)         │
│ ┌ turn row ────────────────────────────────┐  │                              │
│ │ ● …                                      │  │                              │
└───┴──────────────────────────────────────────┴──┴──────────────────────────────┘
```

- Grid: `App` = `flex h-screen flex-col`; below top bar `flex flex-1 min-h-0` → feed
  (`flex-1 min-w-0`) + `DetailPanel` (fixed width, draggable). Detail is always docked — never a
  modal, never overlay.
- StatsBar (6 big cards) is DELETED as a block. Its numbers move into the feed header strip:
  one 28px line above the list, `Всего N · Ошибки N (x%) · Ср. задержка Nms · ток/с N · в буфере N`
  in mono 11px, errors tinted `text-err`. ActivityChart + EngineLoadBar are deleted from the
  main layout (out of v2 scope; engine queue surfaces later in the model dropdown subtitle).
- Responsive: **≥1280px is the primary target** — full three-zone layout. 768–1280: detail panel
  opens as a fixed right drawer (full-height, w-[min(560px,85vw)], same component, backdrop
  `bg-black/50`, closes on Esc) so the feed keeps full width; top bar wraps search onto a second
  row. **<768px is not a target** — render the ≥1280-minimum layout; no mobile work.
- Splitter: 4px vertical strip `hover:bg-accent/40 cursor-col-resize`, drag updates a
  local-zustand `detailWidth` (persisted, clamped 320–720). Double-click resets to 480.

---

## 3. Row anatomy

One line, 40px, grid:
`[4px status rail] [time 72px] [user chip 90px] [model chip] [turn badge] [prompt 1fr truncate] [tok in→out] [duration 56px] [stream/flags 64px]`

1. **Status rail** — 4px wide × full height, `bg-ok/warn/err/info` by `statusColor(e.status)`;
   in-flight rows get `bg-info animate-pulse`. Not a dot-on-the-left of text — a full-height rail,
   scannable as a column.
2. **Time** — `fmtClock` (hh:mm:ss, no ms) mono 12px `text-secondary`.
3. **User chip** — `user_name` (fallback: client_ip) Inter 11px medium in a `rounded border
   border-border bg-bg-overlay px-1.5` chip, `text-primary`; if `identity_source === "ip"` append
   `~` and tooltip "опознан по адресу". Truncate at 90px.
4. **Model chip** — mono 11px `text-secondary`, NO background/border (kills chip rainbow);
   plain text, truncate 140px, tooltip full name.
5. **Turn badge** — see §4.
6. **Prompt** — `e.user_prompt?.trim()` first line, Inter 13px `text-primary truncate`. FALLBACK
   ORDER (fixes complaint 5 — never system noise): `user_prompt` → for `is_tool_step` rows
   `⟳ tool loop step` (muted) → `path` for non-LLM → `приватный ключ` if `e.private`. If a
   `user_prompt` exists it is ALWAYS the extracted human text — the backend already strips system;
   the frontend must not fall back to `request_body` ever. Private rows show path in prompt slot,
   muted.
7. **Tokens** — `in→out` mono 12px `text-secondary tabular-nums`, e.g. `12.4k→890`; `<1000` raw,
   ≥1000 `12.4k`. Missing side: `—`. Both missing: omit.
8. **Duration** — `fmtDur` mono 12px right-aligned; in-flight: em-dash.
9. **Stream indicator** — if `e.stream`: `≈` glyph mono 11px `text-info` + tooltip "stream".
   Media: paperclip icon + count (lucide `Paperclip`, 11px). Private: `hidden` glyph.

**States.** Hover: `bg-bg-raised`. Selected: `bg-accent/10` + left rail doubles to 6px via
inset box-shadow `inset 2px 0 0 var(--accent)` + `text-primary` on all cells. New-row entrance:
`animate-rowIn` (opacity only, 150ms — no translate, no scale, no flash overlay; the `recent`
Set and `animate-flash` are deleted). In-flight: rail pulses, duration `—`, status cell shows
`···` in `text-info`; on completion the row updates IN PLACE (store already does this by id).
Keyboard: ↑/↓ move selection through the visible list, Enter opens detail, Esc clears.

---

## 4. Agent turn grouping

A **turn** = one human message + every tool-loop request it spawned. Grouping source:
`turn_key` (server-computed; entries without it stay single rows — `lib/turns.ts::groupTurns`
already implements the merge logic and is REUSED unchanged; `turnCalls`, `Turn.steps`,
`Turn.errors` all exist).

**Collapsed (default) — one 40px row per turn:**

```
│ █ 12:03:11 [artem] qwen3-235b  ⧉ 5 req  почему сборка падает на этапе…  45.1k→12.8k  1м12с ≈│
```

- `⧉ 5 req` badge: `rounded border border-border bg-bg-overlay px-1.5 mono 11px text-secondary`;
  shows `turnCalls(t)`; hidden when the turn is a single request. ≥1 failed step: badge border
  turns `border-err/50` and tooltip "N из 5 с ошибками".
- Prompt = `lead.user_prompt` (lead = the `turn_started` entry — human text, never tool noise).
- Aggregates: `Turn.promptTokens/evalTokens` sum, `durationMs` sum formatted as `1м12с` for
  ≥60s, status rail = worst of steps (5xx > 4xx > in-flight > 2xx).
- Click anywhere on the collapsed row = select the lead request and EXPAND. Chevron `▸/▾` 12px
  before the badge rotates with `animate-spin90`.

**Expanded:** children rendered as indented sub-rows directly under the turn row (28px tall,
`pl-10`), one per `steps[]` in ts order:

```
    ┆ 12:03:14  tool:read_file          200  8.1k→310   640ms
    ┆ 12:03:19  tool:bash               200  9.0k→512   1.1s
    ┆ 12:03:26  финальный ответ         200  27k→12k    38s   ≈
```

Child label = `tool name extracted from request` if the step's body names a tool
(first `tools[*].function.name` delta vs the lead's tool list — implement
`toolNameFor(step, lead)` in `lib/turns.ts`; fallback `шаг N`), final step = `финальный ответ`.
Children show NO user/model chips. Child click selects that exact request in the detail panel.
Expanded state lives in a local-zustand `expandedTurns: Set<string>` (persisted; collapses
itself when a turn ages out of the buffer). Selected child keeps §3 selected styling; the parent
turn row then shows `bg-accent/5`. Feed count in the header strip counts turns, tooltip shows
`N ходов · M запросов`.

---

## 5. Detail panel

Docked right panel (§2). Header: status rail color square 8px + `method path` mono 13px
truncate + right side `status · duration` mono. Below: exactly three tabs —
`Conversation | Raw SSE | Metrics` (Inter 12px, active = `text-primary` + 2px `bg-accent`
underline; inactive `text-muted`). No other tabs exist. Content never duplicates between tabs.

**Tab 1 — Conversation (default).** One coherent read of the exchange:

- Human message block: `user_prompt` in a prose block (Inter 12.5px, `whitespace-pre-wrap`),
  block label `Вы` `text-faint 10px uppercase`. Prompt media (`media[].in_prompt`) rendered
  inline under the text (MediaGallery, `bg-checker` kept for transparency).
- Assistant answer block, label `Ассистент`: renders `metrics.assembled_text` when present,
  else parsed `response_body` content, else raw `response_body`. **Streaming: while
  `in_flight`, the block re-renders from assembled text as chunks arrive — text replaces
  itself in place, no append-duplication, auto-scrolled only if user is already at bottom.**
- Thinking: if `metrics.thinking_chars > 0` or a thinking segment exists in the response,
  a collapsible `Размышления (12.3k симв.) ▾` section between the blocks, collapsed by
  default, mono 12px muted.
- Tool calls: for turn context, a slim vertical timeline under the answer — one 24px line per
  `steps[]` sibling: `12:03:14 tool:read_file 200 640ms` (same labels as §4 children);
  clicking jumps selection to that request. Hidden when turn has 1 request.
- Media from tool results (`from_tool`) render inline in the timeline row (thumbnails 96px).
- Empty response + `error` field: error box `border-err/30 bg-err/10 text-err` at top.

**Tab 2 — Raw SSE.** The current debug view, unchanged in content: `JsonView` of
`response_body` (or `request_body` toggle: two small `Запрос/Ответ` segmented buttons in the
tab header) + byte sizes + truncation warning. This is the fallback for anything Conversation
can't parse. Copy + Download JSON buttons in tab header (reuse existing CopyBtn/DownloadBtn).

**Tab 3 — Metrics.** A two-column key/value TABLE (not cards — MCard is deleted): rows
`prompt_tokens, eval_tokens, tokens_per_sec, total_duration_ms, duration_ms, ttfb_ms,
done_reason, stream_events, thinking_chars, request_bytes, response_bytes, messages_count,
tools_count, tool_results_count, system_chars` — label Inter 11px `text-muted`, value mono 12px
`tabular-nums text-primary`, `—` for missing. Below the table: connection metadata table
(`client_ip, key_id, user_agent, path, query, content-types, identity_source`). Copy-JSON
button for the whole `metrics` object.

**Empty state:** no selection → centered `text-muted` `Выберите запрос в ленте` + kbd hint
`↑↓ — навигация, Enter — открыть`. Private key: Conversation shows the standard "Содержимое
скрыто" box (keep existing copy), Raw SSE/Metrics still render. In-flight: Conversation shows
prompt immediately, answer block shows a 2px indeterminate bar (thin `bg-accent` shimmer ≤200ms
loop) until first assembled text arrives.

Copy buttons: every code/prose block gets a 20px hover-visible copy icon in its top-right
corner (reuse CopyBtn logic, icon-only variant).

---

## 6. Controls (all local, zero global sync)

Every user preference is browser-local. New store `src/localSettings.ts`:
`create(persist(...))` (zustand/middleware, key `"weblogger-ui-v2"`). Contains:
`filter, query, model, paused, throttleMs, detailWidth, expandedTurns, detailTab`.
Server `config` (via WS `config` msg) becomes DISPLAY-ONLY — it no longer writes into any
control state. The throttle slider is purely local UI pacing: `throttleMs` gates how often
`ingest` flushes into `entries` (batch in `pending`, flush on a `throttleMs` interval, 0 =
immediate). The `set_config` WS message and `sendConfig` are deleted from `ws.ts` — the slider
no longer touches the server, so 5 engineers' settings never collide (complaint 4 solved by
construction). Top-bar order and behavior:

1. **Identity** — `WebLogger` Inter 13px semibold + `liteProxy` mono 11px `text-faint`; upstream
   host as tooltip on it. Static.
2. **Connection** — 8px dot: `bg-ok` online / `bg-warn animate-pulse` connecting / `bg-err`
   offline, tooltip with state text. No label text (was "в эфире").
3. **Search** — w-[240px] focus:w-[320px] transition, `rounded border border-border bg-bg-inset
   h-7 px-2 mono 12px`, placeholder `Поиск… (/)`, `/` focuses, Esc clears. Debounced 150ms,
   writes to localSettings. Persists across reloads.
4. **Status filter** — segmented control `Все 2xx 4xx 5xx`, active segment `bg-bg-overlay
   text-primary`, inactive `text-muted`; count badge per segment in mono 10px (computed from
   buffer). Persisted.
5. **Model dropdown (complaint 6)** — button `model ▾` mono 12px; opens a panel
   (`absolute right-0 w-[320px] panel`), which on open fires `GET {apiUrl("")}/v1/models`
   through the same origin/proxy path (spinner in panel while loading; on failure an inline
   `Не удалось получить список — повторить` retry link, no toast). Rows: model id mono 12px +
   subtitle `последний раз в трафике: 12:03:11` (from buffer; `не видно в трафике` if absent)
   10px `text-faint`. Merge order: live `/v1/models` ∪ models seen in traffic ∪ engine
   `load[].model`; selection persisted; active selection always kept in list. Refresh icon
   button in panel header re-fetches. Selecting filters the feed (existing `model` semantics).
6. **Throttle** — slider 0–3000ms step 50, mono readout `400ms`, title "задержка обновления
   ленты (локальная)". Local only.
7. **Pause** — button toggles `paused`; paused state: icon `Play`, button border `border-warn/40
   text-warn`, feed header shows `+N новых` chip → click flushes (existing pending logic).
8. **Clear** — `POST /api/clear` + `clearLocal()` (unchanged), icon+text, hover `text-err`.
9. **Rate** — right-aligned `412 r/min` mono 11px `text-muted` (existing rpm tick, keep).

---

## 7. Empty / error / loading states

Every surface defines all three; text Inter 12px `text-muted`, icon lucide 28px
`text-faint`, centered. No spinners except the two named.

| Surface | Loading | Empty | Error |
|---|---|---|---|
| Feed (initial WS) | skeleton rows: 8 × 40px `bg-bg-raised` blocks with `animate-pulse` bars | `Ожидание трафика…` / `Направьте клиентов на этот сервис` | WS offline: sticky 28px strip under top bar `bg-err/10 text-err 11px` `Соединение потеряно — переподключение…` (auto-hides on reconnect) |
| Feed (filtered) | — | `Ничего не найдено по фильтру` + button `Сбросить фильтры` (clears query+filter+model in localSettings) | — |
| Detail | — | `Выберите запрос в ленте` | not applicable (selection always exists) |
| Model dropdown | spinner 14px in panel | `Модели не найдены` | inline retry link (§6.5) |
| Conversation | in-flight bar (§5) | — | `error` box (§5); unparsable body → falls back to Raw SSE with a one-line notice `Не удалось разобрать ответ — открыт Raw SSE` |
| Raw SSE | — | `Тело не сохранено` (private/truncated-away) | truncation warning line (existing) |
| Metrics | — | `Метрик нет` (non-LLM rows) | — |

---

## 8. Implementation notes

**tailwind.config.js** — replace color block with §1 tokens; delete `ink`, `cyan2`,
`accent.soft/glow`, both shadows, `brand-grad`, `slidein/flash/shimmer`; add `rowIn/spin90`.
~60 line diff.

**index.css** — delete the 3 radial gradients in `body`, `.glass`, `.glass-soft`, gradient
slider thumb (flat `bg-border` thumb, `accent` focus ring); add `.panel`; keep scrollbar (8px
restyle), `.bg-checker`, `.j-*` JSON colors (map to token-adjacent hues already there). ~50 diff.

**src/localSettings.ts** (NEW, ~80 lines) — zustand persist store per §6. `src/store.ts` —
remove `filter/query/model/paused` initial state (now sourced from localSettings via a `hydrate`
call), remove config writes into controls, keep ingest/pending/trim; add `throttleMs`-gated
flush. ~80 diff.

**src/ws.ts** (~-20) — delete `sendConfig`/`set_config` sender; everything else unchanged.

**src/App.tsx** (~40 rewrite) — top bar + `flex` split + splitter drag logic + Esc/arrow
keyboard handling. Delete StatsBar/EngineLoadBar/ActivityChart imports.

**src/components/TopBar.tsx** (NEW, replaces Header+Toolbar, ~220 lines) — identity, conn dot,
search, segmented filter, ModelDropdown (inline subcomponent), throttle, pause, clear, rate.
Delete `Header.tsx`, `Toolbar.tsx`, `StatsBar.tsx`, `EngineLoadBar.tsx`, `ActivityChart.tsx`.

**src/components/RequestFeed.tsx** (~120 diff) — header strip with aggregate stats; render
grouped turns: collapsed TurnRow + expanded child rows; `expandedTurns` wiring; skeleton and
offline strips. **src/components/RequestRow.tsx** (~150 rewrite) — §3 grid; delete method
column (method shown only in detail header), delete framer-motion, delete `recent` flash prop.

**src/components/DetailPanel.tsx** (~350 rewrite) — §5 three tabs; keep CopyBtn/DownloadBtn/
JsonView/MediaGallery (restyle to tokens, remove motion); delete MCard, Tab type union, tabs
overview/request/response/media/steps. Split Conversation into
`src/components/Conversation.tsx` (~200 NEW) — prompt block, streaming answer (subscribe to
`byId` updates for live replace), thinking collapsible, tool timeline, inline media.

**lib/turns.ts** (+~30) — add `toolNameFor(step, lead)` and `worstStatus(turn)`;
`lib/format.ts` (+~10) — add `fmtDurLong` (1м12с), `fmtTok` (12.4k); delete `methodColor` if
unused after row rewrite (it stays only in detail header or gets deleted — pick one, no
dead code).

**Forbidden (hard):** gradients or `backdrop-blur` on any data surface; emoji in chrome or
empty states; `rounded-xl`/`rounded-2xl`/`rounded-full` on rows, panels, buttons (pill allowed
ONLY on the conn dot and spinner); box-shadows (exception: the drawer backdrop); any animation
>200ms on data rows (the in-flight `animate-pulse` is the sole looping animation); framer-motion
imports anywhere; text below 11px; new global (non-persisted, non-server) state.
