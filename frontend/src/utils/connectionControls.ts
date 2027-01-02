// file: frontend/src/utils/connectionControls.ts
import type { SessionStage, SessionState } from "../types";

const ACTIVE_STAGES = new Set<SessionStage>([
  "starting",
  "awaiting_qr",
  "requesting_code",
  "awaiting_code",
  "linking",
  "initializing",
  "reconnecting",
]);

export interface ConnectionControlsInput {
  state?: SessionState | null;
  stage?: SessionStage | null;
  linked?: boolean | null;
  canUnlink?: boolean | null;
  isAndroid?: boolean | null;
  consentRequired?: boolean | null;
  reason?: string | null;
}

export interface ConnectionControls {
  resume: boolean;
  reconnect: boolean;
  stop: boolean;
  restart: boolean;
  unlink: boolean;
  pairing: boolean;
}

export function connectionControls({
  state: rawState,
  stage: rawStage,
  linked,
  canUnlink,
  isAndroid,
  consentRequired,
  reason,
}: ConnectionControlsInput): ConnectionControls {
  const state: SessionState = rawState || "idle";
  const stage = rawStage ?? undefined;

  const isConnected = stage ? stage === "ready" : state === "connected";
  const isReconnecting = stage ? stage === "reconnecting" : state === "reconnecting";
  const isWaitingQr = state === "waiting_for_qr";
  const isStarting = state === "starting" || state === "linking";
  const isActiveStage = stage
    ? ACTIVE_STAGES.has(stage)
    : isStarting || isWaitingQr || state === "reconnecting";
  const isRunning = isConnected || isActiveStage;
  const isConsentRequired =
    Boolean(consentRequired) || state === "consent_required" || stage === "consent_required";
  const isLoggedOut = state === "logged_out" || stage === "logged_out";
  const isLinked = Boolean(linked) && !isLoggedOut;
  const unlinkIncomplete = state === "error" && reason === "unlink_incomplete";

  return {
    resume: !isRunning && !isConsentRequired && isLinked && !unlinkIncomplete,
    reconnect: isConnected || isReconnecting,
    stop: isRunning,
    restart: !isAndroid,
    unlink: Boolean(canUnlink) && (isLinked || unlinkIncomplete),
    pairing: !isRunning && !isConsentRequired && !isLinked && !unlinkIncomplete,
  };
}
