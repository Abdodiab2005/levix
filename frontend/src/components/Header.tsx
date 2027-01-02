// file: frontend/src/components/Header.tsx

import { CircleHelp, Compass, Globe, Info, Moon, Sun } from "lucide-react";
import { type FC, useEffect, useState } from "react";
import { useI18n } from "../context/I18nContext";
import { LOCALES } from "../i18n/translations";
import type { SessionStatus } from "../types";
import { getBrand } from "../utils/brand";
import { fill } from "../utils/fill";
import { officialLinks, openOfficialLink } from "../utils/officialLinks";
import { PAGE_HELP, resolvePageHelpDetail } from "../utils/pageHelp";
import { AboutPanel } from "./AboutPanel";
import { useGuidedTour } from "./GuidedTour";
import type { ViewTab } from "./Sidebar";
import { Button, Dialog, IconButton, LevixMark, Menu, MenuItem, MenuLabel } from "./ui";

interface HeaderProps {
  /** Unused on phones: the bottom bar "More" item opens the drawer. */
  onToggleMobileMenu: () => void;
  /** The active screen, for page help and the screen tour. */
  view: ViewTab;
  /** Translated title of the active screen. */
  viewTitle: string;
  status: SessionStatus | null;
  /** Controlled About dialog state so legacy `#settings/about` links can open it. */
  aboutOpen: boolean;
  onAboutOpenChange: (open: boolean) => void;
}

export const Header: FC<HeaderProps> = ({
  onToggleMobileMenu: _onToggleMobileMenu,
  view,
  viewTitle,
  status: _status,
  aboutOpen,
  onAboutOpenChange,
}) => {
  const { language, setLanguage, theme, setTheme, t } = useI18n();
  const guided = useGuidedTour();
  const [helpOpen, setHelpOpen] = useState(false);

  // Close page help when navigating to another screen.
  useEffect(() => {
    setHelpOpen(false);
  }, [view]);

  const handleThemeToggle = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  const pageHelp = PAGE_HELP[view];
  const hasTour = Boolean(guided?.hasScreenSteps(view));

  const startTourFromHelp = () => {
    setHelpOpen(false);
    // Wait a tick for the dialog portal to unmount so GuidedTour's dialog guard allows the tour.
    window.setTimeout(() => {
      guided?.startScreenTour(view);
    }, 0);
  };

  return (
    <>
      {/* Fixed LTR geometry matches the native app: brand left, action buttons right in RTL and LTR. */}
      <header
        dir="ltr"
        className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-2 border-b border-line bg-panel/85 px-4 backdrop-blur-md md:px-6"
      >
        {/* Each screen owns its h1. On phones the top bar carries only the brand mark and name. */}
        <div className="flex min-w-0 items-center gap-2 md:hidden">
          <LevixMark state="idle" size={26} />
          <span
            dir="auto"
            className="truncate text-base font-extrabold tracking-tight text-text-main"
          >
            {getBrand().name}
          </span>
        </div>

        <div className="ms-auto flex items-center gap-1 md:gap-3">
          <IconButton
            id="btn-header-page-help"
            variant="ghost"
            className="md:border md:border-line md:bg-panel"
            label={t("pageHelpButton")}
            icon={<Info size={18} className="text-brand-cyan" />}
            onClick={() => setHelpOpen(true)}
          />
          <Menu
            label={t("officialHelp")}
            trigger={
              <IconButton
                id="btn-header-guide"
                variant="ghost"
                className="md:border md:border-line md:bg-panel"
                label={t("officialHelp")}
                icon={<CircleHelp size={18} className="text-brand-cyan" />}
              />
            }
          >
            {hasTour && (
              <MenuItem onSelect={() => guided?.startScreenTour(view)}>
                {t("tourScreenHelp")}
              </MenuItem>
            )}
            <MenuItem onSelect={() => openOfficialLink(officialLinks.docs)}>
              {t("officialDocs")}
            </MenuItem>
            <MenuItem onSelect={() => openOfficialLink(officialLinks.support)}>
              {t("officialSupport")}
            </MenuItem>
            <MenuItem onSelect={() => onAboutOpenChange(true)}>{t("aboutLevix")}</MenuItem>
          </Menu>
          <Menu
            label={t("chooseLanguage")}
            trigger={
              <IconButton
                id="btn-header-lang"
                variant="ghost"
                className="md:border md:border-line md:bg-panel"
                label={t("chooseLanguage")}
                icon={<Globe size={18} className="text-brand-cyan" />}
              />
            }
          >
            <MenuLabel>{t("chooseLanguage")}</MenuLabel>
            {LOCALES.map((locale) => (
              <MenuItem
                key={locale.code}
                checked={language === locale.code}
                onSelect={() => setLanguage(locale.code)}
              >
                {locale.name}
              </MenuItem>
            ))}
          </Menu>

          <IconButton
            id="btn-header-theme"
            variant="ghost"
            className="md:border md:border-line md:bg-panel"
            label={theme === "dark" ? t("lightMode") : t("darkMode")}
            icon={
              theme === "dark" ? (
                <Sun size={18} className="text-brand-cyan" />
              ) : (
                <Moon size={18} className="text-brand-cyan" />
              )
            }
            onClick={handleThemeToggle}
          />
        </div>
      </header>

      <Dialog
        isOpen={helpOpen}
        onClose={() => setHelpOpen(false)}
        title={fill(t("pageHelpTitle"), { page: viewTitle })}
        footer={
          <>
            {hasTour && (
              <Button variant="secondary" icon={<Compass size={16} />} onClick={startTourFromHelp}>
                {t("tourScreenHelp")}
              </Button>
            )}
            <Button variant="primary" onClick={() => setHelpOpen(false)}>
              {t("close")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm leading-relaxed">
          <p className="font-semibold text-text-main">{t(pageHelp.summary)}</p>
          {pageHelp.details.length > 0 && (
            <ul className="list-disc space-y-2 ps-5 text-muted">
              {pageHelp.details.map((detail) => (
                <li key={typeof detail === "string" ? detail : detail.key}>
                  {resolvePageHelpDetail(detail, t)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>

      <Dialog isOpen={aboutOpen} onClose={() => onAboutOpenChange(false)} title={t("aboutLevix")}>
        {aboutOpen && <AboutPanel />}
      </Dialog>
    </>
  );
};
