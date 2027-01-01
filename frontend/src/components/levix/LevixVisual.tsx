/// <reference types="vite/client" />
import { useEffect, useState } from "react";

// Vite: every SVG beside this file in ./assets, by file name.
const files = import.meta.glob("./assets/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

export type LevixVisualName =
  | "merge"
  | "schedule"
  | "stickers"
  | "connect"
  | "reactions"
  | "autodelete"
  | "allclear"
  | "release"
  | "home-day"
  | "home-evening";

function readTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

/** Follows data-theme on <html>. Anything but "light" is dark, like index.css. */
function useThemeName(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">(readTheme);
  useEffect(() => {
    const watcher = new MutationObserver(() => setTheme(readTheme()));
    watcher.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => watcher.disconnect();
  }, []);
  return theme;
}

/** Decorative animated picture. The text beside it carries the meaning. */
export function LevixVisual({ name, className }: { name: LevixVisualName; className?: string }) {
  const theme = useThemeName();
  return <img src={files[`./assets/${name}-${theme}.svg`]} alt="" className={className} />;
}

/** Home greeting picture: day from 05:00 to 16:59 on the device clock, evening otherwise. Mirrored in RTL. */
export function LevixHomeScene({ hour = new Date().getHours() }: { hour?: number }) {
  return (
    <LevixVisual
      name={hour >= 5 && hour < 17 ? "home-day" : "home-evening"}
      className="absolute inset-0 h-full w-full object-cover object-right rtl:-scale-x-100"
    />
  );
}
