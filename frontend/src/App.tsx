// file: frontend/src/App.tsx
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api/client";
import { CrashBanner } from "./components/CrashBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { GuidedTourProvider } from "./components/GuidedTour";
import { Header } from "./components/Header";
import { Sidebar, type ViewTab } from "./components/Sidebar";
import { ToastProvider, useToast } from "./components/Toasts";
import { PageHeader, Spinner, Tabs } from "./components/ui";
import { I18nProvider, useI18n } from "./context/I18nContext";
import { useSocket } from "./hooks/useSocket";
import type { SessionState, SessionStatus } from "./types";
import { mapSessionToCard } from "./utils/accountCardState";
import { initWindowErrorHandlers } from "./utils/errorCapture";
import { hasPendingShare } from "./utils/hostBridge";
import { allowGuardedHashChange, runWithLeaveGuard } from "./utils/leaveGuard";
import { isLegacyAboutHash, placeFor } from "./utils/panelNavigation";
import { legacyPlusRedirect } from "./utils/plusAccess";
import { createVisiblePoller, statusPollDelay, type VisiblePoller } from "./utils/pollSchedule";
import { AIAssistantView } from "./views/AIAssistantView";
import { AutoDeleteView } from "./views/autoDelete/AutoDeleteView";
import { CommandsView } from "./views/CommandsView";
import { ConnectionView } from "./views/ConnectionView";
import { GroupsView } from "./views/GroupsView";
import { LogsView } from "./views/LogsView";
import { TermsConsentDialog } from "./views/legal/TermsConsentDialog";
// Views
import { OverviewView } from "./views/OverviewView";
import { PdfMergeView } from "./views/PdfMergeView";
import { ReactionRulesView } from "./views/reactions/ReactionRulesView";
import { DebtsView } from "./views/records/DebtsView";
import { NotesView } from "./views/records/NotesView";
import { TodosView } from "./views/records/TodosView";
import { WarningsView } from "./views/records/WarningsView";
import { SchedulesView } from "./views/SchedulesView";
import { SettingsView } from "./views/SettingsView";
import { ShareView } from "./views/ShareView";
import { StickerStudioView } from "./views/StickerStudioView";
import { PlusSettings } from "./views/settings/PlusSettings";

const VALID_VIEWS: ViewTab[] = [
  "overview",
  "connection",
  "commands",
  "ai",
  "groups",
  "autodelete",
  "reactions",
  "schedules",
  "share",
  "plus",
  "settings",
  "logs",
  "stickers",
  "pdf",
  "todos",
  "debts",
  "notes",
  "warnings",
];

// #settings/plus moved to #plus. The history entry is replaced, not added.
function applyLegacyPlusHash() {
  const next = legacyPlusRedirect(window.location.hash);
  if (next) window.history.replaceState(null, "", next);
}

function viewFromHash(): ViewTab {
  applyLegacyPlusHash();
  if (hasPendingShare()) window.history.replaceState(null, "", "#share");
  const head = window.location.hash.replace(/^#/, "").split("/")[0] as ViewTab;
  return VALID_VIEWS.includes(head) ? head : "overview";
}

// Levix Plus page. The switch lives with the page because Settings no longer hosts it.
const PlusPage: React.FC = () => {
  const { t } = useI18n();
  // null until the saved value is read, so a toggle can never race the read.
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    api
      .getSettings()
      .then((res) => {
        if (!live) return;
        const row = res?.settings?.find((s: { key: string }) => s.key === "plus_enabled");
        setEnabled(row ? row.value !== false : true);
      })
      .catch(() => {
        // Same default Settings used when its read failed: on.
        if (live) setEnabled(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (enabled === null) return <Spinner label={t("loading")} />;

  return (
    <PlusSettings
      enabled={enabled}
      onEnabledChange={async (value) => {
        await api.updateSetting("plus_enabled", value);
        setEnabled(value);
      }}
    />
  );
};

const MainLayout: React.FC = () => {
  const { t } = useI18n();
  const { toast } = useToast();

  const [currentView, setCurrentView] = useState<ViewTab>(viewFromHash);
  const [aboutOpen, setAboutOpen] = useState(() => {
    if (!isLegacyAboutHash(window.location.hash)) return false;
    window.history.replaceState(null, "", "#settings/general");
    return true;
  });
  const place = placeFor(currentView);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

  // Realtime Socket listener
  const {
    isConnected: socketConnected,
    sessionStatus: socketStatus,
    socket,
  } = useSocket((event, data) => {
    if (event === "status") {
      const state = (data as { state?: string })?.state;
      toast(t(mapSessionToCard({ state } as SessionStatus).labelKey), "info");
    }
  });

  const [initialStatus, setInitialStatus] = useState<Partial<SessionStatus> | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [acceptedStatus, setAcceptedStatus] = useState<SessionStatus | null>(null);
  const socketAtAccept = useRef<SessionStatus | null>(null);
  const statusRequestId = useRef(0);
  const wasConsentRequired = useRef(false);
  const [termsOpen, setTermsOpen] = useState(false);

  const refreshStatus = useCallback(async () => {
    const request = ++statusRequestId.current;
    try {
      const res = await api.getSession();
      if (request !== statusRequestId.current) return null;
      if (res?.session) {
        setInitialStatus({
          ...res.session,
          qr: res.qr ?? null,
          pairingCode: res.pairingCode ?? null,
        });
        return res.session as SessionStatus;
      } else if (res?.status) {
        setInitialStatus(res.status);
        return res.status as SessionStatus;
      }
    } catch {
      // ignore
    } finally {
      setSessionLoaded(true);
    }
    return null;
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const baseStatus: SessionStatus | null =
    initialStatus || socketStatus || acceptedStatus
      ? {
          state: (socketStatus?.state || initialStatus?.state || "idle") as SessionState,
          ...(initialStatus || {}),
          ...(socketStatus || {}),
          // A queued consent snapshot can arrive after the acceptance response.
          ...(acceptedStatus && (!socketStatus || socketStatus.state === "consent_required")
            ? acceptedStatus
            : {}),
        }
      : null;

  const preferHttp = !socketConnected && Boolean(initialStatus);
  const activeStatus: SessionStatus | null = baseStatus
    ? {
        ...baseStatus,
        qr:
          baseStatus.hasQr === false
            ? null
            : preferHttp
              ? (initialStatus?.qr ?? null)
              : (socketStatus?.qr ?? initialStatus?.qr ?? null),
        pairingCode:
          baseStatus.hasPairingCode === false
            ? null
            : preferHttp
              ? (initialStatus?.pairingCode ?? null)
              : (socketStatus?.pairingCode ?? initialStatus?.pairingCode ?? null),
      }
    : null;

  useEffect(() => {
    if (
      acceptedStatus &&
      socketStatus &&
      socketStatus !== socketAtAccept.current &&
      socketStatus.state !== "consent_required"
    ) {
      setAcceptedStatus(null);
    }
  }, [acceptedStatus, socketStatus]);

  useEffect(() => {
    const required = activeStatus?.state === "consent_required";
    if (required && !wasConsentRequired.current) setTermsOpen(true);
    wasConsentRequired.current = required;
  }, [activeStatus?.state]);

  const isConnected = activeStatus?.stage
    ? activeStatus.stage === "ready"
    : activeStatus?.connected === true || activeStatus?.state === "connected";

  const pollDelayMs = statusPollDelay(
    activeStatus?.state,
    Boolean(activeStatus?.qr),
    Boolean(activeStatus?.pairingCode),
    activeStatus?.stage,
  );
  const pollDelayRef = useRef(pollDelayMs);
  pollDelayRef.current = pollDelayMs;
  const prevPollDelayRef = useRef(pollDelayMs);
  const pollerRef = useRef<VisiblePoller | null>(null);

  // Auto-poll in transitional states (starting, linking, waiting_for_qr without QR, reconnecting)
  useEffect(() => {
    const poller = createVisiblePoller({
      run: refreshStatus,
      delay: () => pollDelayRef.current,
    });
    pollerRef.current = poller;
    return () => {
      pollerRef.current = null;
      poller.stop();
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (prevPollDelayRef.current !== pollDelayMs) {
      prevPollDelayRef.current = pollDelayMs;
      pollerRef.current?.reschedule();
    }
  }, [pollDelayMs]);

  // Sync hash with view
  const handleSelectView = (view: ViewTab) => {
    runWithLeaveGuard(() => {
      setCurrentView(view);
      window.location.hash = view;
      window.scrollTo(0, 0);
    });
  };

  useEffect(() => {
    const handleHashChange = () => {
      if (!allowGuardedHashChange()) return;
      applyLegacyPlusHash();
      if (isLegacyAboutHash(window.location.hash)) {
        window.history.replaceState(null, "", "#settings/general");
        setCurrentView("settings");
        setAboutOpen(true);
        return;
      }
      const head = window.location.hash.replace(/^#/, "").split("/")[0] as ViewTab;
      if (!head) setCurrentView("overview");
      else if (VALID_VIEWS.includes(head)) setCurrentView(head);
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  const viewTitles: Record<ViewTab, string> = {
    overview: t("overview"),
    connection: t("connection"),
    commands: t("commands"),
    ai: t("ai"),
    groups: t("groups"),
    autodelete: t("autoDelete"),
    reactions: t("reaction"),
    schedules: t("schedules"),
    share: t("shareTitle"),
    plus: t("plusTitle"),
    settings: t("settings"),
    logs: t("logs"),
    stickers: t("stickers"),
    pdf: t("pdfMerge"),
    todos: t("todosTitle"),
    debts: t("debtsTitle"),
    notes: t("notesTitle"),
    warnings: t("warningsTitle"),
  };

  useEffect(() => {
    const unbind = initWindowErrorHandlers();
    return unbind;
  }, []);

  return (
    <div className="min-h-screen min-h-[100dvh] flex bg-bg text-text-main overflow-x-clip relative">
      <Sidebar
        currentView={currentView}
        viewTitles={viewTitles}
        onSelectView={handleSelectView}
        isOpenMobile={mobileMenuOpen}
        onOpenMobile={() => setMobileMenuOpen(true)}
        onCloseMobile={closeMobileMenu}
        status={activeStatus}
      />

      <div className="flex-1 flex flex-col min-w-0 pb-[var(--panel-nav-height)]">
        <Header
          onToggleMobileMenu={() => setMobileMenuOpen((prev) => !prev)}
          view={currentView}
          viewTitle={viewTitles[currentView]}
          status={activeStatus}
          aboutOpen={aboutOpen}
          onAboutOpenChange={setAboutOpen}
        />

        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
          <CrashBanner />
          {place && place.views.length > 1 && (
            <Tabs<ViewTab>
              aria-label={t(place.label)}
              className="mb-4"
              value={currentView}
              options={place.views.map((value) => ({ value, label: viewTitles[value] }))}
              onChange={handleSelectView}
            />
          )}
          {/* These views have no PageHeader of their own. */}
          {(currentView === "connection" ||
            currentView === "settings" ||
            currentView === "plus") && (
            <PageHeader className="mb-2" title={viewTitles[currentView]} />
          )}
          <ErrorBoundary>
            {currentView === "overview" && (
              <OverviewView
                status={activeStatus}
                viewTitles={viewTitles}
                onNavigate={handleSelectView}
              />
            )}
            {currentView === "connection" && (
              <ConnectionView
                status={activeStatus}
                onRefresh={refreshStatus}
                onStatusUpdate={(s) =>
                  setInitialStatus((prev) => ({
                    ...(prev || {}),
                    ...s,
                    ...(s.hasQr === false ? { qr: null } : {}),
                    ...(s.hasPairingCode === false ? { pairingCode: null } : {}),
                  }))
                }
                onReviewTerms={() => setTermsOpen(true)}
              />
            )}
            {currentView === "ai" && <AIAssistantView />}
            {currentView === "commands" && <CommandsView />}
            {currentView === "schedules" && (
              <SchedulesView isConnected={isConnected} onNavigate={handleSelectView} />
            )}
            {currentView === "share" && (
              <ShareView
                isConnected={isConnected}
                consentRequired={activeStatus?.state === "consent_required" || termsOpen}
                sessionLoaded={sessionLoaded}
                onNavigate={handleSelectView}
              />
            )}
            {currentView === "groups" && <GroupsView />}
            {currentView === "autodelete" && <AutoDeleteView />}
            {currentView === "reactions" && <ReactionRulesView />}
            {currentView === "plus" && <PlusPage />}
            {currentView === "settings" && <SettingsView />}
            {currentView === "stickers" && <StickerStudioView isConnected={isConnected} />}
            {currentView === "pdf" && <PdfMergeView isConnected={isConnected} />}
            {currentView === "todos" && <TodosView />}
            {currentView === "debts" && <DebtsView />}
            {currentView === "notes" && <NotesView />}
            {currentView === "warnings" && <WarningsView />}
            {currentView === "logs" && <LogsView />}
          </ErrorBoundary>
        </main>
      </div>
      <TermsConsentDialog
        isOpen={termsOpen}
        onClose={() => setTermsOpen(false)}
        onAccepted={(next) => {
          socketAtAccept.current = socketStatus;
          statusRequestId.current++;
          setAcceptedStatus(next);
          setInitialStatus((prev) => ({
            ...(prev || {}),
            ...next,
            ...(next.hasQr === false ? { qr: null } : {}),
            ...(next.hasPairingCode === false ? { pairingCode: null } : {}),
          }));
          void refreshStatus().then((fresh) => {
            if (fresh) setAcceptedStatus(fresh.state === "consent_required" ? null : fresh);
          });
        }}
      />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <I18nProvider>
      <ToastProvider>
        <GuidedTourProvider>
          <MainLayout />
        </GuidedTourProvider>
      </ToastProvider>
    </I18nProvider>
  );
};

export default App;
