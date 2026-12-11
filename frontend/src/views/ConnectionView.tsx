// file: frontend/src/views/ConnectionView.tsx

import {
  Check,
  Copy,
  Key,
  Phone,
  QrCode,
  Radio,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Square,
  Unlink,
} from "lucide-react";
import * as QRCode from "qrcode";
import type React from "react";
import type { FC } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../components/Toasts";
import {
  Button,
  Callout,
  Card,
  CodeText,
  Dialog,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  OverflowMenu,
  SegmentedControl,
  Spinner,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import type { MessageKey } from "../i18n/translations";
import type { SessionStage, SessionState, SessionStatus } from "../types";
import { connectionControls } from "../utils/connectionControls";
import { fill } from "../utils/fill";
import { userErrorMessage } from "../utils/userError";
import { ConnectedAccountCard } from "./ConnectedAccountCard";
import { consentReasonText } from "./legal/TermsConsentDialog";

function isAndroidCompanionApp() {
  return typeof window !== "undefined" && Boolean((window as { LevixHost?: unknown }).LevixHost);
}

function subtitleKey({
  stage,
  state,
  isConnected,
  isPaused,
  linked,
  isRequestingCode,
  isAwaitingCode,
  isAwaitingQr,
}: {
  stage: SessionStage | undefined;
  state: SessionState;
  isConnected: boolean;
  isPaused: boolean;
  linked: boolean;
  isRequestingCode: boolean;
  isAwaitingCode: boolean;
  isAwaitingQr: boolean;
}): MessageKey {
  if (isConnected) return "sessionActive";
  if (stage === "initializing") return "connectionInitializingAccount";
  if (isRequestingCode) return "connectionRequestingCodeBody";
  if (isAwaitingCode) return "connectionWaitingCodeBody";
  if (isAwaitingQr) return "accountCardWaitingQr";
  if (stage === "reconnecting" || (!stage && state === "reconnecting")) return "reconnecting";
  if (stage === "linking" || (!stage && state === "linking")) return "connectionFinishingLink";
  if (stage === "starting" || (!stage && state === "starting")) return "connectionInitializing";
  if (isPaused) return "paused";
  return linked ? "connectionSavedReady" : "sessionOffline";
}

interface ConnectionViewProps {
  status: SessionStatus | null;
  onRefresh?: () => Promise<unknown>;
  onStatusUpdate?: (status: Partial<SessionStatus>) => void;
  onReviewTerms: () => void;
}

export const ConnectionView: FC<ConnectionViewProps> = ({
  status,
  onRefresh,
  onStatusUpdate,
  onReviewTerms,
}) => {
  const { t } = useI18n();
  const { toast } = useToast();
  const moreActionsId = useId();
  const unlinkTriggerRef = useRef<HTMLElement | null>(null);
  const wasUnlinkOpenRef = useRef(false);
  const [showUnlinkModal, setShowUnlinkModal] = useState(false);
  const [acting, setActing] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [pairingMethod, setPairingMethod] = useState<"pairing" | "qr">("pairing");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);

  const openUnlinkModal = (trigger?: HTMLElement | null) => {
    unlinkTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setShowUnlinkModal(true);
  };

  useEffect(() => {
    if (showUnlinkModal) {
      wasUnlinkOpenRef.current = true;
      return;
    }
    if (!wasUnlinkOpenRef.current) return;
    wasUnlinkOpenRef.current = false;
    const trigger = unlinkTriggerRef.current;
    unlinkTriggerRef.current = null;
    if (typeof document === "undefined") return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    if (trigger?.isConnected) {
      trigger.focus();
      return;
    }
    document.querySelector<HTMLElement>('[data-tour="connection-start"]')?.focus();
  }, [showUnlinkModal]);

  const state = status?.state || "idle";
  const stage = status?.stage;
  const isConnected = stage ? stage === "ready" : state === "connected";
  const isReconnecting = stage ? stage === "reconnecting" : state === "reconnecting";
  const isInitializing = stage === "initializing";
  const isRequestingCode =
    stage === "requesting_code" ||
    (!stage &&
      state === "waiting_for_qr" &&
      status?.pairingMethod === "pairing" &&
      !status?.hasPairingCode &&
      !status?.pairingCode);
  const isAwaitingCode =
    stage === "awaiting_code" ||
    (!stage &&
      state === "waiting_for_qr" &&
      status?.pairingMethod === "pairing" &&
      Boolean(status?.hasPairingCode || status?.pairingCode));
  const isAwaitingQr =
    stage === "awaiting_qr" ||
    (!stage && state === "waiting_for_qr" && status?.pairingMethod !== "pairing");
  const isWaitingQr = state === "waiting_for_qr";
  const isStarting = state === "starting" || state === "linking";
  const isConsentRequired =
    Boolean(status?.consentRequired) ||
    state === "consent_required" ||
    stage === "consent_required";
  const isPaused = stage ? stage === "paused" : state === "paused";
  const isLoggedOut = state === "logged_out" || stage === "logged_out";
  const linked = Boolean(status?.linked) && !isLoggedOut;
  const unlinkIncomplete = state === "error" && status?.reason === "unlink_incomplete";
  const controls = connectionControls({
    state,
    stage,
    linked: Boolean(status?.linked),
    canUnlink: Boolean(status?.canUnlink),
    isAndroid: isAndroidCompanionApp(),
    consentRequired: Boolean(status?.consentRequired),
    reason: status?.reason,
  });
  const showPairingCard =
    !isInitializing && (isWaitingQr || isAwaitingQr || isRequestingCode || isAwaitingCode);
  const showProgressCard = isInitializing || (isStarting && !showPairingCard);
  const subtitle = t(
    subtitleKey({
      stage,
      state,
      isConnected,
      isPaused,
      linked,
      isRequestingCode,
      isAwaitingCode,
      isAwaitingQr,
    }),
  );
  const isOnline = status?.isOnline !== false;
  const resumeLabel =
    isPaused || state === "disconnected" || state === "retry_exhausted"
      ? t("connectionResumeSession")
      : t("connectionConnect");

  // Generate QR code locally in offline-first mode
  useEffect(() => {
    if (status?.qr) {
      const toDataURL =
        QRCode.toDataURL ||
        (QRCode as { default?: { toDataURL?: typeof QRCode.toDataURL } }).default?.toDataURL;
      if (typeof toDataURL === "function") {
        const styles = getComputedStyle(document.documentElement);
        const lightTheme = document.documentElement.getAttribute("data-theme") === "light";
        const dark = (
          lightTheme ? styles.getPropertyValue("--text") : styles.getPropertyValue("--bg")
        ).trim();
        const light = (
          lightTheme ? styles.getPropertyValue("--panel") : styles.getPropertyValue("--text")
        ).trim();
        toDataURL(status.qr, {
          width: 280,
          margin: 2,
          color: {
            dark,
            light,
          },
        })
          .then((url: string) => setQrDataUrl(url))
          .catch(() => setQrDataUrl(null));
      }
    } else {
      setQrDataUrl(null);
    }
  }, [status?.qr]);

  const handleAction = async (
    actionFn: () => Promise<unknown>,
    successMsg: string,
    fallbackKey: string,
  ) => {
    setActing(true);
    try {
      const res = await actionFn();
      if (res && typeof res === "object" && "session" in res) {
        onStatusUpdate?.(res.session as Partial<SessionStatus>);
      }
      toast(successMsg, "success");
      await onRefresh?.();
    } catch (err: unknown) {
      toast(userErrorMessage(t, err, fallbackKey), "error");
    } finally {
      setActing(false);
    }
  };

  const handleStartPairing = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanPhone = phoneNumber.replace(/\D/g, "");
    if (!cleanPhone) {
      toast(t("connectionPhoneRequired"), "error");
      return;
    }
    if (cleanPhone.startsWith("0")) {
      toast(t("connectionDropLeadingZero"), "error");
      return;
    }
    await handleAction(
      () => api.startSession({ method: "pairing", phone: cleanPhone }),
      t("connectionRequestingPairing"),
      "sessionStartError",
    );
  };

  const handleStartQr = async () => {
    await handleAction(
      () => api.startSession({ method: "qr" }),
      t("connectionStartingQr"),
      "sessionStartError",
    );
  };

  const handleSwitchToPhone = async () => {
    await handleAction(api.stopSession, t("connectionCancelledEnterPhone"), "sessionStopError");
    setPairingMethod("pairing");
  };

  const copyPairingCode = async () => {
    if (!status?.pairingCode) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(status.pairingCode.replace(/\s+/g, ""));
      setCopiedCode(true);
      toast(t("connectionPairingCopied"), "success");
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      toast(userErrorMessage(t, new Error("clipboard unavailable"), "copyFailed"), "error");
    }
  };

  const confirmUnlink = async () => {
    setShowUnlinkModal(false);
    setActing(true);
    try {
      const res = await api.unlinkSession();
      const session =
        res && typeof res === "object" && "session" in res
          ? (res.session as Partial<SessionStatus>)
          : null;
      if (session) onStatusUpdate?.(session);
      if (session?.state === "error" && session.reason === "unlink_incomplete") {
        toast(t("connectionUnlinkIncomplete"), "error");
      } else {
        toast(t("connectionUnlinked"), "success");
      }
      await onRefresh?.();
    } catch (err: unknown) {
      toast(userErrorMessage(t, err, "sessionUnlinkError"), "error");
    } finally {
      setActing(false);
    }
  };

  const overflowControl =
    controls.restart && controls.unlink ? (
      <OverflowMenu id={moreActionsId} label={t("moreActions")}>
        <MenuItem
          icon={<RotateCcw size={16} />}
          onSelect={() => handleAction(api.restartBot, t("restart"), "sessionRestartError")}
          disabled={acting}
        >
          {t("restart")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          danger
          icon={<Unlink size={16} />}
          onSelect={() => openUnlinkModal(document.getElementById(moreActionsId))}
          disabled={acting}
        >
          {t("unlink")}
        </MenuItem>
      </OverflowMenu>
    ) : controls.unlink ? (
      <IconButton
        label={t("unlink")}
        icon={<Unlink size={16} />}
        onClick={(e) => openUnlinkModal(e.currentTarget)}
        disabled={acting}
      />
    ) : controls.restart ? (
      <IconButton
        label={t("restart")}
        icon={<RotateCcw size={16} />}
        onClick={() => handleAction(api.restartBot, t("restart"), "sessionRestartError")}
        disabled={acting}
      />
    ) : null;

  const stopControl = controls.stop ? (
    <IconButton
      label={isConnected ? t("connectionStopSession") : t("connectionCancelAttempt")}
      icon={<Square size={16} />}
      onClick={() => handleAction(api.stopSession, t("stop"), "sessionStopError")}
      disabled={acting}
    />
  ) : null;

  const reconnectControl = controls.reconnect ? (
    <IconButton
      label={isReconnecting ? t("connectionReconnectNow") : t("reconnect")}
      icon={<RefreshCw size={16} />}
      onClick={() => handleAction(api.reconnectSession, t("reconnecting"), "sessionReconnectError")}
      disabled={acting}
    />
  ) : null;

  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      <ConnectedAccountCard status={status} variant="expanded" />

      {isConnected && status?.proxyChanged ? (
        <Callout
          tone="info"
          title={t("connectionProxyChangedTitle")}
          action={
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw size={16} />}
              onClick={() =>
                handleAction(api.reconnectSession, t("reconnecting"), "sessionReconnectError")
              }
              disabled={acting}
            >
              {t("connectionProxyReconnect")}
            </Button>
          }
        >
          {t("connectionProxyChangedBody")}
        </Callout>
      ) : null}

      {/* The account card states the session once; this card only acts on it. */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <p className="text-xs text-muted sm:text-sm">{subtitle}</p>
          {controls.stop && (
            <div className="flex items-center gap-1.5">
              {reconnectControl}
              {stopControl}
              {overflowControl}
            </div>
          )}
        </div>

        {status?.retryInSeconds ? (
          <Callout tone="warn" title={t("connectionReconnectingSoon")}>
            {fill(t("connectionNextAttempt"), { seconds: status.retryInSeconds })}
          </Callout>
        ) : null}

        {/* Known session (paused / idle / disconnected): resume, never QR or pairing codes */}
        {controls.resume && (
          <div className="flex w-full flex-col gap-3 sm:max-w-xl">
            {isPaused && (
              <p className="text-xs leading-relaxed text-muted sm:text-sm">
                {isOnline ? t("connectionPausedResume") : t("connectionPausedOffline")}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                icon={<Radio size={16} />}
                onClick={() => handleAction(api.startSession, resumeLabel, "sessionStartError")}
                disabled={acting}
                data-tour="connection-start"
              >
                {resumeLabel}
              </Button>
              {overflowControl}
            </div>
          </div>
        )}

        {/* No saved session / logged out: QR or pairing code */}
        {controls.pairing && (
          <div className="flex w-full flex-col gap-4" data-tour="connection-pairing">
            <SegmentedControl
              aria-label={t("connection")}
              value={pairingMethod}
              onChange={setPairingMethod}
              className="w-full sm:w-fit"
              options={[
                {
                  value: "pairing",
                  label: t("connectionPairingCodePhone"),
                  icon: <Smartphone size={16} />,
                },
                {
                  value: "qr",
                  label: t("connectionQrScan"),
                  icon: <QrCode size={16} />,
                },
              ]}
            />

            {/* Method 1: Phone Pairing Form */}
            {pairingMethod === "pairing" && (
              <form
                onSubmit={handleStartPairing}
                className="flex w-full flex-col gap-3 sm:max-w-xl"
              >
                <div className="relative">
                  <Phone
                    size={17}
                    className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-muted"
                  />
                  <Input
                    type="tel"
                    aria-label={t("accountProfilePhone")}
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    placeholder={t("connectionPhonePlaceholder")}
                    dir="ltr"
                    className="ps-10"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="submit"
                    variant="primary"
                    icon={<Key size={16} />}
                    disabled={acting}
                    data-tour="connection-start"
                  >
                    {t("connectionGetPairingCode")}
                  </Button>
                  {overflowControl}
                </div>
                <p className="text-xs leading-relaxed text-muted">{t("connectionPairingHint")}</p>
              </form>
            )}

            {/* Method 2: QR Scan Start */}
            {pairingMethod === "qr" && (
              <div className="flex w-full flex-col gap-2 sm:max-w-xl">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    icon={<QrCode size={18} />}
                    onClick={handleStartQr}
                    disabled={acting}
                    data-tour="connection-start"
                  >
                    {t("connectionStartQr")}
                  </Button>
                  {overflowControl}
                </div>
                <p className="text-xs text-muted">{t("connectionQrHint")}</p>
              </div>
            )}
          </div>
        )}
      </Card>

      {unlinkIncomplete && (
        <Card className="flex flex-col items-start gap-4">
          <p className="text-sm text-text-main">{t("connectionUnlinkIncompleteHint")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              onClick={(e) => openUnlinkModal(e.currentTarget)}
              disabled={acting}
            >
              {t("connectionUnlinkRetry")}
            </Button>
            {overflowControl}
          </div>
        </Card>
      )}

      {isConsentRequired && (
        <Card className="flex flex-col items-start gap-4">
          <p className="text-sm text-text-main">{consentReasonText(status?.reason, t)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={onReviewTerms}>
              {t("legalReviewTerms")}
            </Button>
            {overflowControl}
          </div>
        </Card>
      )}

      {/* Starting / Linking / Initializing progress: one line, no empty space */}
      {showProgressCard && (
        <Card className="flex items-center gap-3">
          <RefreshCw size={20} className="shrink-0 animate-spin text-brand-blue" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-bold text-text-main">
              {isInitializing
                ? t("accountCardInitializing")
                : state === "linking"
                  ? t("connectionFinishingLink")
                  : t("connectionInitializing")}
            </p>
            <p className="text-xs text-muted">
              {isInitializing ? t("connectionInitializingAccount") : t("connectionCreatingSocket")}
            </p>
          </div>
        </Card>
      )}

      {/* QR Code / Pairing Container */}
      {showPairingCard && (
        <Card className="mx-auto flex w-full max-w-2xl flex-col items-center text-center">
          {status?.pairingCode ? (
            /* 1. Pairing Code Display with Copy Button & Steps */
            <div className="flex w-full flex-col items-center animate-in fade-in zoom-in-95 duration-300">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-brand-cyan/30 bg-brand-cyan/15 text-brand-cyan">
                <Smartphone size={26} />
              </div>
              <h3 className="mb-1.5 text-lg font-bold text-text-main sm:text-xl">
                {t("connectionPairingCodeTitle")}
              </h3>
              <p className="mb-6 max-w-md text-xs text-muted sm:text-sm">
                {t("connectionWaitingCodeBody")}
              </p>

              <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border-2 border-brand-cyan/40 bg-brand-cyan/10 p-5 shadow-lg shadow-brand-cyan/10 sm:p-6">
                <div className="text-xs font-bold uppercase tracking-wider text-brand-cyan">
                  {t("connectionEightDigit")}
                </div>
                <CodeText className="select-all text-3xl font-extrabold tracking-widest text-brand-cyan sm:text-4xl">
                  {status.pairingCode.length === 8
                    ? `${status.pairingCode.slice(0, 4)} - ${status.pairingCode.slice(4)}`
                    : status.pairingCode}
                </CodeText>
                <Button
                  variant="primary"
                  icon={copiedCode ? <Check size={18} /> : <Copy size={18} />}
                  onClick={copyPairingCode}
                >
                  {copiedCode ? t("connectionCopied") : t("connectionCopyCode")}
                </Button>
              </div>

              {/* Instructions Box */}
              <div className="mt-6 w-full max-w-md rounded-xl border border-line bg-panel-raised p-4 text-start">
                <div className="mb-3 text-xs font-bold text-text-main">
                  {t("connectionStepsTitle")}
                </div>
                <ol className="list-inside list-decimal space-y-2 text-xs leading-relaxed text-muted">
                  <li>{t("connectionStepOpen")}</li>
                  <li>{t("connectionStepLinkedDevices")}</li>
                  <li>
                    <strong className="text-text-main">{t("connectionStepLinkWithPhone")}</strong>
                  </li>
                  <li>{t("connectionStepEnterCode")}</li>
                </ol>
              </div>
            </div>
          ) : !isRequestingCode && !isAwaitingCode && qrDataUrl ? (
            /* 2. QR Code Display with Switch to Phone Option */
            <div className="flex w-full flex-col items-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-brand-cyan/30 bg-brand-cyan/15 text-brand-cyan">
                <QrCode size={26} />
              </div>
              <h3 className="mb-1.5 text-lg font-bold text-text-main">{t("connectionQrScan")}</h3>
              <p className="mb-6 max-w-md text-xs text-muted sm:text-sm">
                {t("connectionScanHint")}
              </p>

              <div
                dir="ltr"
                className="rounded-2xl border border-line bg-panel p-3 shadow-xl animate-in fade-in zoom-in-95 duration-300 sm:p-4"
              >
                <img
                  src={qrDataUrl}
                  alt={t("connectionQrAlt")}
                  dir="ltr"
                  className="block h-56 w-56 rounded-lg sm:h-64 sm:w-64"
                />
              </div>

              {/* Helper for users on mobile who can't scan their own screen */}
              <div className="mt-6 flex w-full max-w-md flex-col items-center gap-2.5 border-t border-line pt-5">
                <p className="text-center text-xs text-muted">{t("connectionSamePhone")}</p>
                <Button
                  variant="secondary"
                  icon={<Smartphone size={16} />}
                  onClick={handleSwitchToPhone}
                  disabled={acting}
                >
                  {t("connectionLinkWithPhoneInstead")}
                </Button>
              </div>
            </div>
          ) : (
            /* 3. Generating / Waiting Spinner */
            <div className="flex flex-col items-center gap-3 py-8">
              <Spinner className="size-8" />
              <span className="animate-pulse text-xs font-semibold text-muted sm:text-sm">
                {isRequestingCode
                  ? t("connectionRequestingCodeBody")
                  : isAwaitingCode
                    ? t("connectionWaitingCodeBody")
                    : t("connectionPreparing")}
              </span>
            </div>
          )}
        </Card>
      )}

      {/* Confirm Unlink Modal */}
      <Dialog
        isOpen={showUnlinkModal}
        onClose={() => setShowUnlinkModal(false)}
        title={t("unlink")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowUnlinkModal(false)}>
              {t("cancel")}
            </Button>
            <Button variant="danger" onClick={confirmUnlink}>
              {t("unlink")}
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-text-main sm:text-sm">
          {t("connectionUnlinkConfirm")}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted sm:text-sm">
          {t("unlinkStickersWarning")}
        </p>
      </Dialog>
    </div>
  );
};
