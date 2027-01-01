// file: frontend/src/views/autoDelete/automationHooks.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";

/**
 * Refreshes an automation view when the tab regains focus, becomes visible,
 * or on a fixed interval while active (not in initial loading state).
 */
export function useBackgroundRefresh(
  active: boolean,
  refresh: () => unknown,
  intervalMs = 30_000,
) {
  useEffect(() => {
    if (!active) return;
    const pull = () => {
      if (document.visibilityState === "hidden") return;
      void refresh();
    };
    window.addEventListener("focus", pull);
    document.addEventListener("visibilitychange", pull);
    const timer = window.setInterval(pull, intervalMs);
    return () => {
      window.removeEventListener("focus", pull);
      document.removeEventListener("visibilitychange", pull);
      window.clearInterval(timer);
    };
  }, [active, refresh, intervalMs]);
}

export interface UseRecipientNamesOptions {
  /** Return false to ignore a recipient name (for example raw JIDs). */
  acceptName?: (name: string) => boolean;
  onError?: (err: unknown) => void;
}

/** Loads the dashboard recipient id -> display name map once and lets callers remember picked names. */
export function useRecipientNames(options: UseRecipientNamesOptions = {}) {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  const acceptRef = useRef(options.acceptName);
  const onErrorRef = useRef(options.onError);
  acceptRef.current = options.acceptName;
  onErrorRef.current = options.onError;

  useEffect(() => {
    let cancelled = false;
    api
      .getRecipients()
      .then((res) => {
        if (cancelled) return;
        const map = new Map<string, string>();
        for (const item of res.recipients) {
          if (!item.name) continue;
          if (acceptRef.current && !acceptRef.current(item.name)) continue;
          map.set(item.id, item.name);
        }
        setNames(map);
      })
      .catch((err) => {
        if (!cancelled) onErrorRef.current?.(err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const remember = useCallback((jid: string, label: string) => {
    if (!jid || !label) return;
    if (acceptRef.current && !acceptRef.current(label)) return;
    setNames((prev) => {
      if (prev.get(jid) === label) return prev;
      const next = new Map(prev);
      next.set(jid, label);
      return next;
    });
  }, []);

  return { names, remember };
}
