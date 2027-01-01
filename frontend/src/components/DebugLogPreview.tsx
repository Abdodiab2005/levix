// file: frontend/src/components/DebugLogPreview.tsx

import type React from "react";
import { useI18n } from "../context/I18nContext";
import { formatByteSize } from "../utils/byteSize";
import { cn } from "../utils/cn";
import { Disclosure } from "./ui";

/** Machine text (JSON, logs, licence files): left-to-right, wrapped and selectable. */
export function CodeBlock({ className, children }: { className?: string; children: string }) {
  return (
    <pre
      dir="ltr"
      lang="en"
      className={cn(
        "overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-panel-raised p-3 font-mono text-xs leading-relaxed text-text-main select-text",
        className,
      )}
    >
      {children}
    </pre>
  );
}

/** What a report carries: the diagnostics JSON and the debug log under it. */
export function DiagnosticsData({ data, debugLog }: { data: unknown; debugLog?: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      <CodeBlock>{JSON.stringify(data, null, 2)}</CodeBlock>
      <DebugLogPreview debugLog={debugLog} />
    </div>
  );
}

/**
 * The technical debug log, as both previews show it: a collapsed disclosure
 * with its size, and preformatted wrapped text once opened. The same bytes the
 * backend forwards with the send, never the raw log files.
 */
export const DebugLogPreview: React.FC<{ debugLog?: string | null }> = ({ debugLog }) => {
  const { t } = useI18n();
  if (!debugLog) return null;
  const bytes = new TextEncoder().encode(debugLog).length;

  return (
    <div className="w-full min-w-0">
      <Disclosure
        summary={
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="min-w-0 break-words text-sm font-semibold text-text-main">
              {t("debugLogSectionLabel")}
            </span>
            <span className="text-xs text-muted tabular-nums">{formatByteSize(bytes, t)}</span>
          </span>
        }
      >
        <p className="mb-2 text-xs leading-relaxed text-muted">{t("debugLogHint")}</p>
        <CodeBlock className="max-h-64">{debugLog}</CodeBlock>
      </Disclosure>
    </div>
  );
};
