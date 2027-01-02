import { type HostSource, type PendingShare, takePendingShare } from "./hostBridge";

export interface ScheduleShareDraft {
  file: HostSource | null;
  text: string;
  toStatus: boolean;
}

let activeShare: PendingShare | null = null;
let scheduleDraft: ScheduleShareDraft | null = null;
let pdfDraft: HostSource[] | null = null;

/**
 * Consume the Android one-shot share once and hold it in memory across
 * React remounts until the operator completes or clears it.
 */
export function claimPendingShare(): PendingShare | null {
  const incoming = takePendingShare();
  if (incoming) activeShare = incoming;
  return activeShare;
}

export function clearActiveShare() {
  activeShare = null;
}

export function setScheduleShareDraft(draft: ScheduleShareDraft) {
  scheduleDraft = draft;
}

export function consumeScheduleShareDraft(): ScheduleShareDraft | null {
  const draft = scheduleDraft;
  scheduleDraft = null;
  return draft;
}

export function setPdfShareDraft(files: HostSource[]) {
  pdfDraft = files.slice();
}

export function consumePdfShareDraft(): HostSource[] | null {
  const draft = pdfDraft;
  pdfDraft = null;
  return draft;
}
