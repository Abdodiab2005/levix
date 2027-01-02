import { useCallback, useEffect, useRef, useState } from "react";
import {
  browserLeaveGuardEnv,
  createLeaveGuard,
  type LeaveGuardController,
} from "../utils/leaveGuard";

export interface UseLeaveGuardOptions {
  /** Guard navigation and browser/WebView back while true. */
  active: boolean;
  /** Runs when the user confirms leaving; awaited before navigation finishes. */
  onLeave: () => void | Promise<void>;
  /** Synchronous best-effort cleanup when the user confirms a page reload/close. */
  onUnloadLeave?: () => void;
}

export interface LeaveGuardState {
  confirmOpen: boolean;
  leaving: boolean;
  requestLeave: () => void;
  stay: () => void;
  confirmLeave: () => void;
}

/**
 * Guard any long-running job against accidental exit (browser/Android back,
 * panel navigation, hash change, link click, or reload) while leaving the app
 * to the Android home screen untouched.
 */
export function useLeaveGuard({
  active,
  onLeave,
  onUnloadLeave,
}: UseLeaveGuardOptions): LeaveGuardState {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const onLeaveRef = useRef(onLeave);
  const onUnloadLeaveRef = useRef(onUnloadLeave);
  onLeaveRef.current = onLeave;
  onUnloadLeaveRef.current = onUnloadLeave;

  const controllerRef = useRef<LeaveGuardController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createLeaveGuard(browserLeaveGuardEnv(), {
      onPromptChange: setConfirmOpen,
      onLeavingChange: setLeaving,
      onConfirmLeave: () => onLeaveRef.current(),
      onUnloadLeave: () => onUnloadLeaveRef.current?.(),
    });
  }

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (!active) {
      controller.deactivate();
      return;
    }

    controller.activate();

    const onPopState = () => controller.handlePopState();
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!controller.handleBeforeUnload()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onPageHide = (event: PageTransitionEvent) => {
      controller.handlePageHide(event.persisted);
    };
    const onVisibilityChange = () => {
      controller.handleVisibilityChange(document.visibilityState);
    };
    const onClickCapture = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.hasAttribute("download")) return;
      if (controller.handleLinkClick(anchor.href, anchor.getAttribute("target"))) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    window.addEventListener("popstate", onPopState);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("click", onClickCapture, true);

    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("click", onClickCapture, true);
      controller.deactivate();
    };
  }, [active]);

  const requestLeave = useCallback(() => {
    controllerRef.current?.requestCancel();
  }, []);

  const stay = useCallback(() => {
    controllerRef.current?.stay();
  }, []);

  const confirmLeave = useCallback(() => {
    void controllerRef.current?.confirmLeave();
  }, []);

  return { confirmOpen, leaving, requestLeave, stay, confirmLeave };
}
