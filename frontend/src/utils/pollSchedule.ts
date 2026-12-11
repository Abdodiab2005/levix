// file: frontend/src/utils/pollSchedule.ts
import type { SessionStage, SessionState } from "../types";

export const TRANSITIONAL_POLL_DELAY_MS = 2000;
export const STEADY_POLL_DELAY_MS = 15000;

export function statusPollDelay(
  state: SessionState | string | null | undefined,
  hasQr?: boolean | null,
  hasPairingCode?: boolean | null,
  stage?: SessionStage | string | null,
): number {
  const isTransitional =
    stage === "initializing" ||
    state === "starting" ||
    state === "linking" ||
    state === "reconnecting" ||
    (state === "waiting_for_qr" && !hasQr && !hasPairingCode);

  return isTransitional ? TRANSITIONAL_POLL_DELAY_MS : STEADY_POLL_DELAY_MS;
}

export interface VisibilityDocumentLike {
  readonly visibilityState?: string;
  addEventListener?: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener?: (type: "visibilitychange", listener: () => void) => void;
}

export interface VisiblePollerOptions<T = unknown> {
  run: () => Promise<T> | T;
  delay: number | (() => number);
  immediate?: boolean;
  onResult?: (result: T) => void;
  doc?: VisibilityDocumentLike | null;
  isVisible?: () => boolean;
  subscribeVisibility?: (onChange: () => void) => (() => void) | undefined;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: any) => void;
}

export interface VisiblePoller {
  stop: () => void;
  reschedule: () => void;
}

export function createVisiblePoller<T = unknown>(options: VisiblePollerOptions<T>): VisiblePoller {
  const targetDoc: VisibilityDocumentLike | undefined =
    options.doc !== undefined
      ? (options.doc ?? undefined)
      : typeof globalThis.document !== "undefined"
        ? globalThis.document
        : undefined;

  const checkVisible =
    options.isVisible ?? (() => (targetDoc ? targetDoc.visibilityState !== "hidden" : true));

  const subscribe =
    options.subscribeVisibility ??
    ((onChange: () => void) => {
      if (!targetDoc || typeof targetDoc.addEventListener !== "function") {
        return () => {};
      }
      targetDoc.addEventListener("visibilitychange", onChange);
      return () => {
        targetDoc.removeEventListener?.("visibilitychange", onChange);
      };
    });

  const scheduleTimer =
    options.setTimer ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));

  const cancelTimer =
    options.clearTimer ??
    ((handle: unknown) => {
      globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
    });

  let stopped = false;
  let inFlight = false;
  let hasTimer = false;
  let timerHandle: unknown = null;
  let wasVisible = Boolean(checkVisible());
  let pendingVisibleRun = false;

  function resolveDelay(): number {
    const raw = typeof options.delay === "function" ? options.delay() : options.delay;
    return Number.isFinite(raw) && raw >= 0 ? raw : 0;
  }

  function cancelPendingTimer(): void {
    if (!hasTimer) return;
    const handle = timerHandle;
    hasTimer = false;
    timerHandle = null;
    cancelTimer(handle);
  }

  function onTimer(): void {
    hasTimer = false;
    timerHandle = null;
    if (stopped) return;
    if (!checkVisible()) {
      wasVisible = false;
      return;
    }
    wasVisible = true;
    execute();
  }

  function scheduleNext(): void {
    if (stopped || inFlight || hasTimer) return;
    if (!checkVisible()) {
      wasVisible = false;
      return;
    }
    wasVisible = true;
    const ms = resolveDelay();
    hasTimer = true;
    timerHandle = scheduleTimer(onTimer, ms);
  }

  function afterSettle(): void {
    if (stopped) return;
    if (!checkVisible()) {
      wasVisible = false;
      pendingVisibleRun = false;
      return;
    }
    wasVisible = true;
    if (pendingVisibleRun) {
      pendingVisibleRun = false;
      execute();
      return;
    }
    scheduleNext();
  }

  function execute(): void {
    if (stopped || inFlight) return;
    if (!checkVisible()) {
      wasVisible = false;
      return;
    }
    cancelPendingTimer();
    inFlight = true;
    pendingVisibleRun = false;

    let promise: Promise<T>;
    try {
      promise = Promise.resolve(options.run());
    } catch (err) {
      promise = Promise.reject(err);
    }

    promise.then(
      (result) => {
        inFlight = false;
        if (stopped) return;
        options.onResult?.(result);
        if (stopped) return;
        afterSettle();
      },
      () => {
        inFlight = false;
        if (stopped) return;
        afterSettle();
      },
    );
  }

  function onVisibilityChange(): void {
    if (stopped) return;
    const nowVisible = Boolean(checkVisible());
    if (!nowVisible) {
      wasVisible = false;
      pendingVisibleRun = false;
      cancelPendingTimer();
      return;
    }
    if (!wasVisible) {
      wasVisible = true;
      cancelPendingTimer();
      if (inFlight) {
        pendingVisibleRun = true;
      } else {
        execute();
      }
    } else if (!inFlight && !hasTimer) {
      scheduleNext();
    }
  }

  const unsubscribe = subscribe(onVisibilityChange);

  if (wasVisible) {
    if (options.immediate) {
      execute();
    } else {
      scheduleNext();
    }
  }

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      pendingVisibleRun = false;
      cancelPendingTimer();
      unsubscribe?.();
    },
    reschedule(): void {
      if (stopped) return;
      if (!checkVisible()) {
        wasVisible = false;
        pendingVisibleRun = false;
        cancelPendingTimer();
        return;
      }
      wasVisible = true;
      if (inFlight) return;
      cancelPendingTimer();
      scheduleNext();
    },
  };
}
