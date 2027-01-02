// Pure leave-guard state machine and active-guard navigation registry.
// Kept DOM-free so unit tests can drive every exit path with fakes.

export const GUARD_STATE_KEY = "__levixLeaveGuard";

export type PendingLeaveAction =
  | { kind: "back" }
  | { kind: "hash"; hash: string }
  | { kind: "href"; href: string; target?: string | null }
  | { kind: "callback"; run: () => void }
  | { kind: "cancel" };

export interface LeaveGuardEnv {
  getHref(): string;
  getHash(): string;
  getHistoryState(): unknown;
  getHistoryLength(): number;
  pushState(state: unknown, url: string): void;
  replaceState(state: unknown, url: string): void;
  historyBack(): void;
  leaveBack(hadPriorHistory: boolean): void;
  setHash(hash: string): void;
  navigateHref(href: string, target?: string | null): void;
}

export interface LeaveGuardCallbacks {
  onPromptChange(open: boolean): void;
  onLeavingChange?(leaving: boolean): void;
  onConfirmLeave(): void | Promise<void>;
  onUnloadLeave?(): void;
}

export interface LeaveGuardController {
  readonly id: string;
  isActive(): boolean;
  isPromptOpen(): boolean;
  isLeaving(): boolean;
  activate(): void;
  deactivate(): void;
  handlePopState(): void;
  handleHashChange(): boolean;
  handleLinkClick(href: string, target?: string | null): boolean;
  interceptNavigation(proceed: () => void): boolean;
  requestCancel(): void;
  stay(): void;
  confirmLeave(): Promise<void>;
  handleBeforeUnload(): boolean;
  handlePageHide(persisted: boolean): void;
  handleVisibilityChange(state: string): void;
}

let seq = 0;
let activeGuard: LeaveGuardController | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isGuardState(state: unknown, guardId: string): boolean {
  return isRecord(state) && state[GUARD_STATE_KEY] === guardId;
}

function withGuardState(base: unknown, guardId: string): Record<string, unknown> {
  return { ...(isRecord(base) ? base : {}), [GUARD_STATE_KEY]: guardId };
}

function withoutGuardState(base: unknown): Record<string, unknown> | null {
  if (!isRecord(base)) return null;
  const copy: Record<string, unknown> = { ...base };
  delete copy[GUARD_STATE_KEY];
  return Object.keys(copy).length > 0 ? copy : null;
}

function normalizeHash(hash: string): string {
  if (!hash) return "";
  return hash.startsWith("#") ? hash : `#${hash}`;
}

export function createLeaveGuard(
  env: LeaveGuardEnv,
  callbacks: LeaveGuardCallbacks,
  options: { registerGlobal?: boolean } = {},
): LeaveGuardController {
  const registerGlobal = options.registerGlobal !== false;
  const id = `levix-guard-${++seq}`;
  let active = false;
  let promptOpen = false;
  let leaving = false;
  let sentinelPushed = false;
  let guardedHref = "";
  let guardedHash = "";
  let preGuardHistoryLength = 1;
  let ignoringPopCount = 0;
  let pendingAction: PendingLeaveAction | null = null;
  let sawBeforeUnload = false;

  const setPrompt = (open: boolean) => {
    if (promptOpen === open) return;
    promptOpen = open;
    callbacks.onPromptChange(open);
  };

  const setLeaving = (next: boolean) => {
    if (leaving === next) return;
    leaving = next;
    callbacks.onLeavingChange?.(next);
  };

  const unregister = () => {
    if (registerGlobal && activeGuard === controller) activeGuard = null;
  };

  const pushSentinel = () => {
    env.pushState(withGuardState(env.getHistoryState(), id), guardedHref);
    sentinelPushed = true;
  };

  const controller: LeaveGuardController = {
    id,
    isActive: () => active,
    isPromptOpen: () => promptOpen,
    isLeaving: () => leaving,

    activate() {
      if (active) return;
      active = true;
      setLeaving(false);
      sawBeforeUnload = false;
      pendingAction = null;
      guardedHref = env.getHref();
      guardedHash = normalizeHash(env.getHash());
      preGuardHistoryLength = Math.max(1, env.getHistoryLength());
      pushSentinel();
      if (registerGlobal) activeGuard = controller;
    },

    deactivate() {
      unregister();
      const wasActive = active;
      active = false;
      sawBeforeUnload = false;
      pendingAction = null;
      setPrompt(false);
      if (wasActive && sentinelPushed && !leaving) {
        sentinelPushed = false;
        if (isGuardState(env.getHistoryState(), id)) {
          ignoringPopCount += 1;
          env.historyBack();
        }
      }
      setLeaving(false);
    },

    handlePopState() {
      if (ignoringPopCount > 0) {
        ignoringPopCount -= 1;
        return;
      }
      if (!active || leaving) return;
      const currentHash = normalizeHash(env.getHash());
      pushSentinel();
      pendingAction =
        currentHash !== guardedHash ? { kind: "hash", hash: currentHash } : { kind: "back" };
      setPrompt(true);
    },

    handleHashChange() {
      if (!active || leaving) return true;
      const nextHash = normalizeHash(env.getHash());
      if (nextHash === guardedHash) return true;
      env.replaceState(withGuardState(env.getHistoryState(), id), guardedHref);
      sentinelPushed = true;
      pendingAction = { kind: "hash", hash: nextHash };
      setPrompt(true);
      return false;
    },

    handleLinkClick(href, target) {
      if (!active || leaving) return false;
      if (target && target !== "_self") return false;
      pendingAction = { kind: "href", href, target };
      setPrompt(true);
      return true;
    },

    interceptNavigation(proceed) {
      if (!active || leaving) {
        proceed();
        return true;
      }
      pendingAction = { kind: "callback", run: proceed };
      setPrompt(true);
      return false;
    },

    requestCancel() {
      if (!active || leaving) return;
      pendingAction = { kind: "cancel" };
      setPrompt(true);
    },

    stay() {
      if (leaving) return;
      pendingAction = null;
      setPrompt(false);
    },

    async confirmLeave() {
      if (!active || leaving) return;
      setLeaving(true);
      const action = pendingAction;
      pendingAction = null;
      unregister();
      try {
        await callbacks.onConfirmLeave();
      } catch {
        // A cleanup failure must never trap the user on the screen.
      }
      active = false;
      sawBeforeUnload = false;
      setPrompt(false);
      setLeaving(false);

      const hasSentinel = sentinelPushed && isGuardState(env.getHistoryState(), id);
      sentinelPushed = false;

      if (action?.kind === "back") {
        const hadPriorHistory = preGuardHistoryLength > 1;
        if (hasSentinel) {
          ignoringPopCount += 1;
          env.leaveBack(hadPriorHistory);
        } else if (hadPriorHistory) {
          env.historyBack();
        }
        return;
      }

      if (action?.kind === "hash") {
        if (hasSentinel) env.replaceState(withoutGuardState(env.getHistoryState()), guardedHref);
        env.setHash(action.hash);
        return;
      }

      if (action?.kind === "callback") {
        if (hasSentinel) env.replaceState(withoutGuardState(env.getHistoryState()), guardedHref);
        action.run();
        return;
      }

      if (action?.kind === "href") {
        if (hasSentinel) env.replaceState(withoutGuardState(env.getHistoryState()), guardedHref);
        env.navigateHref(action.href, action.target);
        return;
      }

      if (hasSentinel) {
        ignoringPopCount += 1;
        env.historyBack();
      }
    },

    handleBeforeUnload() {
      if (!active || leaving) return false;
      sawBeforeUnload = true;
      return true;
    },

    handlePageHide(persisted) {
      // Leaving the app to the Android home screen hides the WebView without
      // firing beforeunload; only cancel when the user confirmed a real unload.
      if (!active || leaving || persisted || !sawBeforeUnload) return;
      sawBeforeUnload = false;
      leaving = true;
      unregister();
      callbacks.onUnloadLeave?.();
    },

    handleVisibilityChange(state) {
      if (state === "visible") sawBeforeUnload = false;
    },
  };

  return controller;
}

/** Run `proceed` immediately unless an active leave guard intercepts it. */
export function runWithLeaveGuard(proceed: () => void): boolean {
  if (!activeGuard) {
    proceed();
    return true;
  }
  return activeGuard.interceptNavigation(proceed);
}

/** Let a hashchange handler proceed unless an active leave guard blocked it. */
export function allowGuardedHashChange(): boolean {
  if (!activeGuard) return true;
  return activeGuard.handleHashChange();
}

export function browserLeaveGuardEnv(): LeaveGuardEnv {
  return {
    getHref: () => window.location.href,
    getHash: () => window.location.hash,
    getHistoryState: () => window.history.state,
    getHistoryLength: () => window.history.length,
    pushState: (state, url) => window.history.pushState(state, "", url),
    replaceState: (state, url) => window.history.replaceState(state, "", url),
    historyBack: () => window.history.back(),
    leaveBack: (hadPriorHistory) => {
      if (!hadPriorHistory) {
        window.history.back();
        return;
      }
      // Step 1 pops our sentinel entry; step 2 goes back to the previous page.
      // A two-step pop works even if history.go(-2) would be ignored at index 1.
      let done = false;
      const step2 = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        window.history.back();
      };
      const timer = window.setTimeout(() => {
        done = true;
        window.removeEventListener("popstate", step2);
      }, 500);
      window.addEventListener("popstate", step2, { once: true });
      window.history.back();
    },
    setHash: (hash) => {
      window.location.hash = hash;
    },
    navigateHref: (href, target) => {
      if (target && target !== "_self") window.open(href, target);
      else window.location.assign(href);
    },
  };
}
