// The Android bridge carries references and small JSON only.
import { ApiError } from "../api/client";
import type { StickerUpload } from "../types";

interface LevixHost {
  getInstallChannel?(): string;
  hasPendingPlayUpdate?(): boolean;
  openOfficialLink?(url: string): boolean;
  playCheckUpdate?(id: string): string;
  playStartUpdate?(id: string): string;
  playCompleteUpdate?(id: string): string;
  playMaybeReview?(id: string): string;
  getReviewPromptsEnabled?(): boolean;
  setReviewPromptsEnabled?(enabled: boolean): boolean;
  plusConfigured?(): boolean;
  plusProduct?(id: string): string;
  plusPurchase?(id: string, offerToken: string, installationId: string): string;
  plusRestore?(id: string): string;
  plusPendingPurchases?(id: string): string;
  plusManage?(): string;
  takePendingSticker?(): string;
  takePendingShare?(): string;
  hasPendingShare?(): boolean;
  pickStickerSource?(id: string): string;
  pickFile?(id: string): string;
  uploadBackup?(id: string, token: string, maxBytes: number): string;
  saveBackup?(id: string, token: string, fileName: string): string;
  uploadSource?(id: string, token: string, name: string, maxBytes: number): string;
  uploadForm?(
    id: string,
    path: string,
    payloadJson: string,
    token: string,
    maxBytes: number,
  ): string;
  exportFile?(
    id: string,
    action: string,
    path: string,
    method: string,
    jsonBody: string,
    name: string,
    mime: string,
  ): string;
  cancel?(id: string): void;
}

type HostReply = { ok: boolean; code?: string; cancelled?: boolean };
type HostResult = HostReply & {
  error?: string;
  status?: number;
  body?: string;
  name?: string;
  dir?: string;
  token?: string;
  url?: string;
  mime?: string;
  size?: number;
};
declare global {
  interface Window {
    LevixHost?: LevixHost;
  }
}

const host = () => window.LevixHost;
export const hasHostBridge = () => host() != null;
export const isAndroidHost = hasHostBridge;
export const isPlusConfigured = () => host()?.plusConfigured?.() === true;
const waiting = new Map<string, (value: HostReply) => void>();
const progress = new Map<string, (bytes: number, total: number) => void>();
let installed = false;

function installDone() {
  if (installed) return;
  installed = true;
  (
    window as Window & { __levixHostDone?: (id: string, result: HostReply) => void }
  ).__levixHostDone = (id, result) => {
    const done = waiting.get(id);
    waiting.delete(id);
    progress.delete(id);
    done?.(result);
  };
  (
    window as Window & { __levixHostProgress?: (id: string, bytes: number, total: number) => void }
  ).__levixHostProgress = (id, bytes, total) => progress.get(id)?.(bytes, total);
}

function call<T extends HostReply = HostResult>(
  method:
    | "pickStickerSource"
    | "pickFile"
    | "uploadSource"
    | "uploadForm"
    | "exportFile"
    | "uploadBackup"
    | "saveBackup"
    | "plusProduct"
    | "plusPurchase"
    | "plusRestore"
    | "plusPendingPurchases"
    | "playCheckUpdate"
    | "playStartUpdate"
    | "playCompleteUpdate"
    | "playMaybeReview",
  args: (string | number)[],
  signal?: AbortSignal,
  onProgress?: (bytes: number, total: number) => void,
): Promise<T> {
  const h = host();
  const fn = h?.[method];
  if (!h || typeof fn !== "function")
    return Promise.resolve({ ok: false, code: "UNAVAILABLE" } as T);
  installDone();
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (result: HostReply) => {
      signal?.removeEventListener("abort", abort);
      progress.delete(id);
      resolve(result as T);
    };
    const abort = () => h.cancel?.(id);
    if (signal?.aborted) return finish({ ok: false, cancelled: true });
    waiting.set(id, finish);
    if (onProgress) progress.set(id, onProgress);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const raw =
        method === "playCheckUpdate" ||
        method === "playStartUpdate" ||
        method === "playCompleteUpdate" ||
        method === "playMaybeReview"
          ? h[method]?.(id)
          : method === "plusProduct"
            ? h.plusProduct?.(id)
            : method === "plusPurchase"
              ? h.plusPurchase?.(id, args[0] as string, args[1] as string)
              : method === "plusRestore"
                ? h.plusRestore?.(id)
                : method === "plusPendingPurchases"
                  ? h.plusPendingPurchases?.(id)
                  : method === "pickStickerSource"
                    ? h.pickStickerSource?.(id)
                    : method === "pickFile"
                      ? h.pickFile?.(id)
                      : method === "uploadSource"
                        ? h.uploadSource?.(
                            id,
                            args[0] as string,
                            args[1] as string,
                            args[2] as number,
                          )
                        : method === "uploadForm"
                          ? h.uploadForm?.(
                              id,
                              args[0] as string,
                              args[1] as string,
                              args[2] as string,
                              args[3] as number,
                            )
                          : method === "uploadBackup"
                            ? h.uploadBackup?.(id, args[0] as string, args[1] as number)
                            : method === "saveBackup"
                              ? h.saveBackup?.(id, args[0] as string, args[1] as string)
                              : h.exportFile?.(
                                  id,
                                  args[0] as string,
                                  args[1] as string,
                                  args[2] as string,
                                  args[3] as string,
                                  args[4] as string,
                                  args[5] as string,
                                );
      const reply = JSON.parse(raw || "") as HostResult;
      if (!reply.ok) {
        waiting.delete(id);
        finish(reply);
      }
    } catch {
      waiting.delete(id);
      finish({ ok: false, code: "UNAVAILABLE" });
    }
  });
}

export type PlayUpdateStatus =
  | "available"
  | "up_to_date"
  | "downloading"
  | "downloaded"
  | "started"
  | "cancelled"
  | "unavailable";
export type PlayResult = HostReply & { status?: PlayUpdateStatus; versionCode?: number };
export const nativeInstallChannel = () => host()?.getInstallChannel?.();
export const nativeUpdatePending = () => host()?.hasPendingPlayUpdate?.() === true;
export const reviewPromptsEnabled = () => host()?.getReviewPromptsEnabled?.() === true;
export function setReviewPromptsEnabled(enabled: boolean): boolean {
  const h = host();
  if (!h?.setReviewPromptsEnabled) return false;
  h.setReviewPromptsEnabled(enabled);
  const saved = reviewPromptsEnabled() === enabled;
  if (saved) window.dispatchEvent(new Event("levix-review-prefs"));
  return saved;
}
let pendingPlayCheck: Promise<PlayResult> | null = null;
export function playUpdate(action: "check" | "start" | "complete" | "review"): Promise<PlayResult> {
  const method = {
    check: "playCheckUpdate",
    start: "playStartUpdate",
    complete: "playCompleteUpdate",
    review: "playMaybeReview",
  } as const;
  if (action !== "check") return call<PlayResult>(method[action], []);
  if (!pendingPlayCheck) {
    pendingPlayCheck = call<PlayResult>(method.check, []).finally(() => {
      pendingPlayCheck = null;
    });
  }
  return pendingPlayCheck;
}

type PlusFailure = { ok: false; code?: string; status?: "cancelled" | "error" };
export type PlusProductResult =
  | PlusFailure
  | {
      ok: true;
      productId: string;
      basePlanId: string;
      offerId: string | null;
      offerToken: string;
      formattedPrice: string;
      billingPeriod: string;
      introduction: {
        formattedPrice: string;
        billingPeriod: string;
        billingCycleCount: number;
      } | null;
    };
export type PlusPurchaseResult =
  | PlusFailure
  | { ok: true; status: "pending" }
  | {
      ok: true;
      status: "purchased";
      purchaseToken: string;
      productId: string;
      packageName: string;
      acknowledged: boolean;
    };
export type PlusRestoreResult = PlusFailure | { ok: true; purchases: PlusPurchaseResult[] };
export type PlusPendingPurchasesResult =
  | PlusFailure
  | {
      ok: true;
      purchases: Omit<Extract<PlusPurchaseResult, { status: "purchased" }>, "ok">[];
    };

export function plusProduct(): Promise<PlusProductResult> {
  return call<PlusProductResult>("plusProduct", []);
}

export function plusPurchase(
  offerToken: string,
  installationId: string,
): Promise<PlusPurchaseResult> {
  return call<PlusPurchaseResult>("plusPurchase", [offerToken, installationId]);
}

export function plusRestore(): Promise<PlusRestoreResult> {
  return call<PlusRestoreResult>("plusRestore", []);
}

export function plusPendingPurchases(): Promise<PlusPendingPurchasesResult> {
  return call<PlusPendingPurchasesResult>("plusPendingPurchases", []);
}

export function plusManage(): HostReply {
  try {
    return JSON.parse(host()?.plusManage?.() || "") as HostReply;
  } catch {
    return { ok: false, code: "UNAVAILABLE" };
  }
}

export interface HostSource {
  token: string;
  url: string;
  name: string;
  mime: string;
  size: number;
}
export interface PendingSticker extends HostSource {
  intent: "create" | "save";
}
export interface PendingShare {
  items: HostSource[];
  text: string | null;
}
export function canPickHostSource(): boolean {
  return typeof host()?.pickStickerSource === "function";
}
export function canHostExport(): boolean {
  return typeof host()?.exportFile === "function";
}
export async function pickHostSource(): Promise<HostSource | null> {
  const result = await call("pickStickerSource", []);
  if (!result.ok && !result.cancelled) throw apiError(result);
  return result.ok && result.token && result.url ? (result as HostSource) : null;
}
export function takePendingSticker(): PendingSticker | null {
  try {
    const h = host();
    const result = h?.takePendingSticker ? JSON.parse(h.takePendingSticker()) : null;
    return result?.ok && result.token && result.url && ["create", "save"].includes(result.intent)
      ? result
      : null;
  } catch {
    return null;
  }
}

/** A login redirect drops the #share hash, so the panel asks after it loads. */
export function hasPendingShare(): boolean {
  try {
    return host()?.hasPendingShare?.() === true;
  } catch {
    return false;
  }
}

export function takePendingShare(): PendingShare | null {
  try {
    const h = host();
    const result = h?.takePendingShare ? JSON.parse(h.takePendingShare()) : null;
    if (!result?.ok) return null;
    const rawItems = Array.isArray(result.items) ? result.items : [];
    const items: HostSource[] = rawItems.filter(
      (item: unknown): item is HostSource =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as HostSource).token === "string" &&
        typeof (item as HostSource).url === "string" &&
        typeof (item as HostSource).name === "string" &&
        typeof (item as HostSource).mime === "string" &&
        typeof (item as HostSource).size === "number",
    );
    const text = typeof result.text === "string" && result.text.trim() ? result.text : null;
    if (items.length === 0 && !text) return null;
    return { items, text };
  } catch {
    return null;
  }
}

function apiError(result: HostResult): ApiError {
  if (result.status === 401) window.location.href = "/login";
  const body = result.body;
  const data = body
    ? (() => {
        try {
          return JSON.parse(body);
        } catch {
          return null;
        }
      })()
    : null;
  const code = result.cancelled
    ? "CANCELLED"
    : result.code === "UNAVAILABLE"
      ? "STORAGE_UNAVAILABLE"
      : result.code;
  return new ApiError(
    result.status || 0,
    data?.error || result.error || code || "Sticker operation failed",
    data || { code },
  );
}

export async function uploadHostSource(
  token: string,
  name: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<StickerUpload> {
  const result = await call("uploadSource", [token, name, maxBytes], signal);
  if (!result.ok || !result.status || result.status < 200 || result.status >= 300)
    throw apiError(result);
  try {
    return JSON.parse(result.body || "") as StickerUpload;
  } catch {
    throw new ApiError(result.status, "Invalid upload response", { code: "INTERNAL" });
  }
}

/** The native multipart upload exists only next to the native any-file picker. */
export function canHostUploadForm(): boolean {
  return typeof host()?.uploadForm === "function" && typeof host()?.pickFile === "function";
}

/** Any openable file through the native picker (feedback, scheduled media). */
export async function pickHostFile(): Promise<HostSource | null> {
  const result = await call("pickFile", []);
  if (!result.ok && !result.cancelled) throw apiError(result);
  return result.ok && result.token && result.url ? (result as HostSource) : null;
}

/** Backup picker only needs the document token, name and size. */
export async function pickHostBackupFile(): Promise<{
  token: string;
  name: string;
  size: number;
} | null> {
  const result = await call("pickFile", []);
  if (!result.ok && !result.cancelled) throw apiError(result);
  return result.ok && result.token && result.name && typeof result.size === "number"
    ? { token: result.token, name: result.name, size: result.size }
    : null;
}

export function canHostBackupUpload(): boolean {
  return typeof host()?.uploadBackup === "function" && typeof host()?.pickFile === "function";
}

export function canHostBackupSave(): boolean {
  return typeof host()?.saveBackup === "function";
}

export async function uploadHostBackup(
  token: string,
  maxBytes: number,
  signal?: AbortSignal,
  onProgress?: (bytes: number, total: number) => void,
): Promise<{ uploadId: string; size: number } | "UNAVAILABLE" | "CANCELLED"> {
  const result = await call("uploadBackup", [token, maxBytes], signal, onProgress);
  if (result.code === "UNAVAILABLE") return "UNAVAILABLE";
  if (result.cancelled) return "CANCELLED";
  if (!result.ok || !result.status || result.status < 200 || result.status >= 300)
    throw apiError(result);
  try {
    return JSON.parse(result.body || "") as { uploadId: string; size: number };
  } catch {
    throw new ApiError(result.status, "Invalid upload response", { code: "INTERNAL" });
  }
}

export async function saveHostBackup(
  token: string,
  fileName: string,
): Promise<"SAVED" | "UNAVAILABLE" | "CANCELLED"> {
  const result = await call("saveBackup", [token, fileName]);
  if (result.code === "UNAVAILABLE") return "UNAVAILABLE";
  if (result.cancelled) return "CANCELLED";
  if (!result.ok) throw apiError(result);
  return "SAVED";
}

/**
 * Multipart POST of a host-picked file plus small text fields, streamed
 * natively (feedback attachment, scheduled-message media). The panel route
 * must be one of the paths the bridge allowlists.
 */
export async function uploadHostForm<T = unknown>(
  path: string,
  payload: Record<string, string>,
  token: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<T> {
  const result = await call("uploadForm", [path, JSON.stringify(payload), token, maxBytes], signal);
  if (!result.ok || !result.status || result.status < 200 || result.status >= 300)
    throw apiError(result);
  try {
    return (result.body ? JSON.parse(result.body) : {}) as T;
  } catch {
    throw new ApiError(result.status || 0, "Invalid upload response", { code: "INTERNAL" });
  }
}

export async function hostExport(
  action: "share" | "save",
  path: string,
  method: "GET" | "POST",
  jsonBody: string,
  fileName: string,
  mime: string,
): Promise<HostResult> {
  const result = await call("exportFile", [action, path, method, jsonBody, fileName, mime]);
  if (!result.ok) throw apiError(result);
  return result;
}
