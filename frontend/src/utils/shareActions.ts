// Pure type-to-action rules for the Android Share-to-Levix panel screen.
// Mirrors android/app/src/main/java/net/leviro/levix/ShareIncoming.kt so both
// layers agree on which actions are supported (and which are hidden).

export type ShareKind = "image" | "video" | "audio" | "pdf" | "document";

export type ShareAction = "sendNow" | "schedule" | "postStatus" | "makeSticker" | "mergePdfs";

export interface ShareItemLike {
  name: string;
  mime: string;
  size: number;
}

export const SHARE_MAX_ITEMS = 10;
export const SHARE_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const SHARE_STICKER_MAX_BYTES = 16 * 1024 * 1024;
export const SHARE_SCHEDULE_DOC_MAX_BYTES = 20 * 1024 * 1024;
export const SHARE_PDF_MAX_FILES = 8;
export const SHARE_PDF_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const SHARE_PDF_MAX_TOTAL_BYTES = 12 * 1024 * 1024;

const MIME_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
const STATUS_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const TOOL_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function normalizeShareMime(raw?: string | null): string {
  const base = String(raw || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return MIME_RE.test(base) ? base : "application/octet-stream";
}

export function classifyShareItem(mime: string, name: string): ShareKind {
  const base = normalizeShareMime(mime);
  if (
    base === "application/pdf" ||
    (base.startsWith("application/") && name.trim().toLowerCase().endsWith(".pdf"))
  ) {
    return "pdf";
  }
  if (base.startsWith("image/")) return "image";
  if (base.startsWith("video/")) return "video";
  if (base.startsWith("audio/")) return "audio";
  return "document";
}

export function isStatusableShareMime(mime: string): boolean {
  const base = normalizeShareMime(mime);
  return STATUS_IMAGE_MIMES.has(base) || base.startsWith("video/") || base.startsWith("audio/");
}

export function isStickerableShareItem(item: ShareItemLike): boolean {
  if (item.size <= 0 || item.size > SHARE_STICKER_MAX_BYTES) return false;
  const base = normalizeShareMime(item.mime);
  return STATUS_IMAGE_MIMES.has(base) || base.startsWith("video/");
}

export function isSchedulableShareItem(item: ShareItemLike): boolean {
  if (item.size <= 0 || item.size > SHARE_MAX_FILE_BYTES) return false;
  const base = normalizeShareMime(item.mime);
  const hasMediaTools =
    TOOL_IMAGE_MIMES.has(base) || base.startsWith("video/") || base.startsWith("audio/");
  return hasMediaTools
    ? item.size <= SHARE_MAX_FILE_BYTES
    : item.size <= SHARE_SCHEDULE_DOC_MAX_BYTES;
}

export function canMergeSharedPdfs(items: readonly ShareItemLike[]): boolean {
  if (items.length < 2 || items.length > SHARE_PDF_MAX_FILES) return false;
  if (!items.every((item) => classifyShareItem(item.mime, item.name) === "pdf")) return false;
  if (!items.every((item) => item.size > 0 && item.size <= SHARE_PDF_MAX_FILE_BYTES)) return false;
  return items.reduce((sum, item) => sum + item.size, 0) <= SHARE_PDF_MAX_TOTAL_BYTES;
}

/** Returns only the actions valid for this payload. Unsupported combinations are omitted. */
export function visibleShareActions(
  items: readonly ShareItemLike[],
  text?: string | null,
): ShareAction[] {
  const cleanText = String(text || "").trim();
  if (items.length === 0) {
    return cleanText ? ["sendNow", "schedule"] : [];
  }
  const actions: ShareAction[] = ["sendNow"];
  if (items.length === 1) {
    const item = items[0];
    if (isSchedulableShareItem(item)) actions.push("schedule");
    if (isStatusableShareMime(item.mime) && item.size > 0 && item.size <= SHARE_MAX_FILE_BYTES) {
      actions.push("postStatus");
    }
    if (isStickerableShareItem(item)) actions.push("makeSticker");
  } else if (canMergeSharedPdfs(items)) {
    actions.push("mergePdfs");
  }
  return actions;
}
