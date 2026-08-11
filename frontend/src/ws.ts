import { useEffect, useRef } from "react";
import { useStore } from "./store";
import type { ServerMsg } from "./types";

declare global {
  interface Window {
    __DASHBOARD_PATH__?: string;
  }
}

/** Base path the SPA is mounted at (injected by the backend, with a fallback). */
export function dashboardBase(): string {
  const injected = window.__DASHBOARD_PATH__;
  if (injected && injected !== "__DASHBOARD_PATH__") return injected.replace(/\/$/, "");
  // fallback: strip trailing slash from the path we were served at
  const p = window.location.pathname.replace(/\/$/, "");
  return p || "/logger";
}

export function apiUrl(suffix: string): string {
  return dashboardBase() + suffix;
}

/** Connects to the live stream, dispatches into the store, exposes sendConfig. */
export function useLogStream() {
  const wsRef = useRef<WebSocket | null>(null);
  const sendRef = useRef<(cfg: { flush_interval_ms: number }) => void>(() => {});

  useEffect(() => {
    let closedByUs = false;
    let backoff = 500;
    let timer: number | undefined;

    const { init, ingest, setConfig, setConn, setLoad } = useStore.getState();

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const url = `${proto}://${location.host}${dashboardBase()}/ws`;
      const ws = new WebSocket(url);
      wsRef.current = ws;
      setConn("connecting");

      ws.onopen = () => {
        backoff = 500;
        setConn("online");
      };
      ws.onmessage = (ev) => {
        let msg: ServerMsg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === "init") {
          init(msg.entries ?? [], msg.stats, msg.config);
          if (msg.load) setLoad(msg.load);
        } else if (msg.type === "load") setLoad(msg.load ?? []);
        else if (msg.type === "batch") ingest(msg.entries ?? [], msg.stats);
        else if (msg.type === "config") setConfig(msg.config);
      };
      ws.onclose = () => {
        setConn("offline");
        if (!closedByUs) {
          timer = window.setTimeout(connect, backoff);
          backoff = Math.min(backoff * 1.6, 8000);
        }
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* noop */
        }
      };
    };

    sendRef.current = (cfg) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "set_config", ...cfg }));
      }
    };

    connect();
    return () => {
      closedByUs = true;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
    };
  }, []);

  return { sendConfig: (ms: number) => sendRef.current({ flush_interval_ms: ms }) };
}
