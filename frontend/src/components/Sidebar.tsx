// file: frontend/src/components/Sidebar.tsx

import {
  ArrowLeft,
  Bot,
  FileText,
  FolderOpen,
  House,
  LogOut,
  Menu,
  Radio,
  Settings,
  Shield,
  Terminal,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { type FC, useLayoutEffect, useRef } from "react";
import { useI18n } from "../context/I18nContext";
import { usePlusStatus } from "../hooks/usePlusStatus";
import type { SessionStatus } from "../types";
import { getBrand } from "../utils/brand";
import { cn } from "../utils/cn";
import { officialLinks, openOfficialLink } from "../utils/officialLinks";
import { dailyPlaces, manageViews, placeFor } from "../utils/panelNavigation";
import { accessFromStatus } from "../utils/plusAccess";
import {
  Button,
  CrownIcon,
  IconButton,
  LevixMark,
  type LevixMarkState,
  PlusBadge,
  Scrim,
  useFocusTrap,
} from "./ui";

export type ViewTab =
  | "overview"
  | "connection"
  | "commands"
  | "ai"
  | "groups"
  | "autodelete"
  | "reactions"
  | "schedules"
  | "share"
  | "plus"
  | "settings"
  | "logs"
  | "stickers"
  | "pdf"
  | "todos"
  | "debts"
  | "notes"
  | "warnings";

const placeIcons = { overview: House, workspace: FolderOpen, automations: Workflow };
const manageIcons = {
  connection: Radio,
  groups: Users,
  commands: Terminal,
  ai: Bot,
  plus: CrownIcon,
  settings: Settings,
  logs: FileText,
};

const mobileItem =
  "h-auto min-w-0 flex-col justify-start gap-0.5 px-0.5 py-1 text-xs font-semibold aria-[current]:bg-transparent aria-[current]:hover:bg-transparent [&>span:first-child]:rounded-xl [&>span:first-child]:p-1 [&>span:first-child]:transition-colors";
const mobileItemActive = "[&>span:first-child]:bg-selected [&>span:first-child]:text-brand-cyan";

interface SidebarProps {
  currentView: ViewTab;
  viewTitles: Record<ViewTab, string>;
  onSelectView: (view: ViewTab) => void;
  isOpenMobile: boolean;
  onOpenMobile: () => void;
  onCloseMobile: () => void;
  status?: SessionStatus | null;
}

function sidebarMarkState(status?: SessionStatus | null): LevixMarkState {
  if (!status) return "idle";
  if (
    status.isOnline === false ||
    status.state === "disconnected" ||
    status.state === "retry_exhausted"
  ) {
    return "offline";
  }
  if (
    status.state === "starting" ||
    status.state === "linking" ||
    status.state === "reconnecting"
  ) {
    return "loading";
  }
  if (status.state === "error") return "error";
  return "idle";
}

export const Sidebar: FC<SidebarProps> = ({
  currentView,
  viewTitles,
  onSelectView,
  isOpenMobile,
  onOpenMobile,
  onCloseMobile,
  status,
}) => {
  const { t } = useI18n();
  const { available: plusAvailable, status: plusStatus } = usePlusStatus();
  const plusActive = accessFromStatus(plusStatus, plusAvailable) === "active";

  const isInApp = typeof (window as any).LevixHost?.closePanel === "function";

  const brand = getBrand();

  const currentPlace = placeFor(currentView);
  const drawer = useRef<HTMLDivElement>(null);
  const bottomBar = useRef<HTMLElement>(null);
  useFocusTrap(drawer, isOpenMobile, onCloseMobile);

  // Include wrapped labels and the safe area. At md the hidden bar measures zero.
  useLayoutEffect(() => {
    const bar = bottomBar.current;
    if (!bar) return;
    const root = document.documentElement;
    const resize = new ResizeObserver(() => {
      const height = bar.offsetHeight;
      root.style.setProperty("--panel-nav-height", `${height}px`);
      if (!height) onCloseMobile();
    });
    resize.observe(bar, { box: "border-box" });
    return () => {
      resize.disconnect();
      root.style.removeProperty("--panel-nav-height");
    };
  }, [onCloseMobile]);

  function select(view: ViewTab) {
    onSelectView(view);
    onCloseMobile();
  }

  function renderPlaces(mobile: boolean) {
    return dailyPlaces.map((place) => {
      const Icon = placeIcons[place.label];
      const active = currentPlace === place;
      return (
        <Button
          key={place.label}
          aria-current={active ? "page" : undefined}
          variant="ghost"
          size={mobile ? "sm" : "md"}
          className={mobile ? cn(mobileItem, active && mobileItemActive) : "w-full justify-start"}
          icon={<Icon size={mobile ? 18 : 20} />}
          onClick={() => select(place.views[0])}
        >
          {t(place.label)}
        </Button>
      );
    });
  }

  return (
    <>
      {isOpenMobile && (
        <Scrim
          tabIndex={-1}
          className="fixed z-40 md:hidden"
          onClick={onCloseMobile}
          label={t("closeNavigation")}
        />
      )}
      {/* A div, because aside cannot take the dialog role the phone drawer needs.
          The nav inside is the landmark. */}
      <div
        id="panel-sidebar"
        ref={drawer}
        tabIndex={-1}
        // Modal only while open on a phone. The four attributes travel together.
        {...(isOpenMobile && {
          role: "dialog",
          "aria-modal": true,
          "aria-label": t("mainNavigation"),
          "data-overlay": "dialog",
        })}
        className={cn(
          "fixed start-0 top-0 bottom-0 z-50 flex w-72 shrink-0 flex-col overflow-y-auto border-e border-line bg-rail pb-[env(safe-area-inset-bottom)] transition-transform duration-200 ease-out",
          "md:sticky md:z-auto md:h-screen md:w-64 md:supports-[height:100dvh]:h-dvh",
          isOpenMobile
            ? "translate-x-0"
            : "max-md:invisible max-md:-translate-x-full rtl:max-md:translate-x-full",
        )}
      >
        <div className="flex items-center justify-between border-b border-line p-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-panel">
              <LevixMark state={sidebarMarkState(status)} size={26} label={brand.name} />
              {plusActive && (
                <span
                  role="img"
                  aria-label={t("navPlusActiveLabel")}
                  title={t("navPlusActiveLabel")}
                  className="absolute -top-1.5 -end-1.5 flex size-5 items-center justify-center rounded-full border border-line bg-panel text-brand-purple"
                >
                  <CrownIcon size={12} />
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="truncate text-base font-extrabold leading-tight tracking-tight text-text-main">
                {brand.name}
              </div>
              <div className="mt-0.5 truncate text-xs leading-none text-muted">{brand.tagline}</div>
            </div>
          </div>
          <IconButton
            className="md:hidden"
            label={t("closeNavigation")}
            icon={<X size={18} />}
            onClick={onCloseMobile}
          />
        </div>

        <nav
          className="min-h-20 flex-1 space-y-1 overflow-y-auto p-3"
          data-tour="sidebar-nav"
          aria-label={t("mainNavigation")}
        >
          {renderPlaces(false)}
          <h2 className="px-3 pt-4 pb-1 text-xs font-bold uppercase tracking-wider text-faint">
            {t("manage")}
          </h2>
          {manageViews(plusAvailable).map((view) => {
            const Icon = manageIcons[view];
            const active = currentView === view;
            return (
              <Button
                key={view}
                variant="ghost"
                className="w-full justify-start"
                icon={<Icon size={20} />}
                aria-current={active ? "page" : undefined}
                onClick={() => select(view)}
              >
                <span className="truncate">{viewTitles[view]}</span>
                {view === "plus" && plusActive && (
                  <PlusBadge className="ms-auto shrink-0">{t("plusStateActive")}</PlusBadge>
                )}
              </Button>
            );
          })}
        </nav>

        <div className="flex flex-col gap-1 border-t border-line p-3">
          {isInApp && (
            <Button
              variant="ghost"
              className="w-full justify-start"
              icon={<ArrowLeft size={20} className="rtl:-scale-x-100" />}
              onClick={() => (window as any).LevixHost.closePanel()}
            >
              <span className="truncate">{t("backToApp")}</span>
            </Button>
          )}
          <form action="/logout" method="POST" className="m-0">
            <Button
              type="submit"
              variant="ghost"
              className="w-full justify-start text-danger hover:bg-danger/10 hover:text-danger"
              icon={<LogOut size={20} className="rtl:-scale-x-100" />}
            >
              <span className="truncate">{t("logout")}</span>
            </Button>
          </form>
        </div>

        <div className="flex flex-col gap-2.5 border-t border-line p-4 text-xs text-faint">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="font-mono">{brand.version ? `v${brand.version}` : ""}</span>
            <span className="flex items-center gap-1.5">
              <Shield size={14} className="text-brand-cyan" /> Local-first
            </span>
          </div>
          <div className="truncate text-xs text-muted">
            &copy; {brand.copyrightYear || 2026}{" "}
            <a
              href={officialLinks.portfolio}
              onClick={(event) => {
                event.preventDefault();
                openOfficialLink(officialLinks.portfolio);
              }}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-cyan hover:underline"
            >
              {brand.developer}
            </a>{" "}
            (
            <a
              href={officialLinks.studio}
              onClick={(event) => {
                event.preventDefault();
                openOfficialLink(officialLinks.studio);
              }}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-cyan hover:underline"
            >
              {brand.studio}
            </a>
            )
          </div>
        </div>
      </div>
      <nav
        ref={bottomBar}
        aria-label={t("mainNavigation")}
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 gap-1 border-t border-line bg-panel p-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] md:hidden"
      >
        {renderPlaces(true)}
        <Button
          size="sm"
          variant="ghost"
          aria-current={currentPlace ? undefined : "true"}
          className={cn(mobileItem, !currentPlace && mobileItemActive)}
          icon={<Menu size={18} />}
          aria-controls="panel-sidebar"
          aria-expanded={isOpenMobile}
          aria-haspopup="dialog"
          onClick={onOpenMobile}
        >
          {t("more")}
        </Button>
      </nav>
    </>
  );
};
