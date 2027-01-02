// Panel Share-to-Levix action visibility & type classification rules.
// Verifies unsupported combinations are hidden (omitted), not disabled.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canMergeSharedPdfs,
  classifyShareItem,
  SHARE_MAX_FILE_BYTES,
  SHARE_PDF_DEFAULT_LIMITS,
  SHARE_SCHEDULE_DOC_MAX_BYTES,
  SHARE_STICKER_MAX_BYTES,
  visibleShareActions,
} from "../frontend/src/utils/shareActions.ts";
import { equal, finish, ok, ROOT, section } from "./harness.mjs";

const item = (mime, name, size = 4096) => ({ mime, name, size });
const acts = (items, text = null) => visibleShareActions(items, text).join(",");

section("classification");
equal("jpeg -> image", classifyShareItem("image/jpeg", "a.jpg"), "image");
equal("mp4 -> video", classifyShareItem("video/mp4; codecs=avc1", "v.mp4"), "video");
equal("ogg -> audio", classifyShareItem("audio/ogg", "a.ogg"), "audio");
equal("pdf mime -> pdf", classifyShareItem("application/pdf", "doc"), "pdf");
equal(
  "generic application mime with .pdf name -> pdf",
  classifyShareItem("application/octet-stream", "invoice.PDF"),
  "pdf",
);
equal("zip -> document", classifyShareItem("application/zip", "archive.zip"), "document");
equal("plain text file -> document", classifyShareItem("text/plain", "notes.txt"), "document");

section("action visibility by shared payload type");
equal("empty payload shows no actions", acts([], ""), "");
equal("whitespace text shows no actions", acts([], "   \n "), "");
equal("text only shows sendNow and schedule", acts([], "hello"), "sendNow,schedule");

equal(
  "single photo <= 16 MiB shows sendNow, schedule, postStatus, makeSticker",
  acts([item("image/jpeg", "photo.jpg", SHARE_STICKER_MAX_BYTES)]),
  "sendNow,schedule,postStatus,makeSticker",
);
equal(
  "single photo > 16 MiB hides makeSticker",
  acts([item("image/jpeg", "big.jpg", SHARE_STICKER_MAX_BYTES + 1)]),
  "sendNow,schedule,postStatus",
);
equal(
  "single SVG hides postStatus and makeSticker",
  acts([item("image/svg+xml", "logo.svg")]),
  "sendNow,schedule",
);
equal(
  "single video <= 16 MiB shows sendNow, schedule, postStatus, makeSticker",
  acts([item("video/mp4", "clip.mp4")]),
  "sendNow,schedule,postStatus,makeSticker",
);
equal(
  "single video > 16 MiB hides makeSticker",
  acts([item("video/mp4", "long.mp4", SHARE_MAX_FILE_BYTES)]),
  "sendNow,schedule,postStatus",
);
equal(
  "single audio shows sendNow, schedule, postStatus (no makeSticker)",
  acts([item("audio/mpeg", "voice.mp3")]),
  "sendNow,schedule,postStatus",
);
equal(
  "single PDF <= 20 MiB shows sendNow and schedule only",
  acts([item("application/pdf", "doc.pdf", SHARE_SCHEDULE_DOC_MAX_BYTES)]),
  "sendNow,schedule",
);
equal(
  "single PDF > 20 MiB hides schedule",
  acts([item("application/pdf", "huge.pdf", SHARE_SCHEDULE_DOC_MAX_BYTES + 1)]),
  "sendNow",
);
equal(
  "single document <= 20 MiB shows sendNow and schedule only",
  acts([item("application/zip", "pack.zip")]),
  "sendNow,schedule",
);

section("multi-item batches and PDF merge eligibility");
equal(
  "2 PDFs within limits show sendNow and mergePdfs only",
  acts([item("application/pdf", "a.pdf", 1024), item("application/pdf", "b.pdf", 2048)]),
  "sendNow,mergePdfs",
);
equal(
  "8 PDFs at total limit show sendNow and mergePdfs",
  acts(
    Array.from({ length: 8 }, (_, i) =>
      item("application/pdf", `${i}.pdf`, (SHARE_PDF_DEFAULT_LIMITS.total * 1024 * 1024) / 8),
    ),
  ),
  "sendNow,mergePdfs",
);
equal(
  "9 PDFs hide mergePdfs",
  acts(Array.from({ length: 9 }, (_, i) => item("application/pdf", `${i}.pdf`, 1024))),
  "sendNow",
);
equal(
  "a higher saved limit shows mergePdfs for bigger files",
  canMergeSharedPdfs(
    [
      item("application/pdf", "a.pdf", 20 * 1024 * 1024),
      item("application/pdf", "b.pdf", 20 * 1024 * 1024),
    ],
    { count: 8, each: 24, total: 48 },
  ),
  true,
);

equal(
  "2 PDFs exceeding per-file 8 MiB hide mergePdfs",
  acts([
    item("application/pdf", "a.pdf", SHARE_PDF_DEFAULT_LIMITS.each * 1024 * 1024 + 1),
    item("application/pdf", "b.pdf", 1024),
  ]),
  "sendNow",
);
equal(
  "2 PDFs exceeding total 12 MiB hide mergePdfs",
  acts([
    item("application/pdf", "a.pdf", 7 * 1024 * 1024),
    item("application/pdf", "b.pdf", 6 * 1024 * 1024),
  ]),
  "sendNow",
);
equal(
  "mixed PDF + image hides mergePdfs, schedule, postStatus, makeSticker",
  acts([item("application/pdf", "a.pdf"), item("image/png", "b.png")]),
  "sendNow",
);
equal(
  "multiple images show sendNow only",
  acts([item("image/jpeg", "1.jpg"), item("image/jpeg", "2.jpg")]),
  "sendNow",
);
equal(
  "canMergeSharedPdfs false for 1 PDF",
  canMergeSharedPdfs([item("application/pdf", "a.pdf")]),
  false,
);

section("ShareView hides unsupported actions instead of disabling them");
const shareViewSource = readFileSync(join(ROOT, "frontend/src/views/ShareView.tsx"), "utf8");
for (const action of ["sendNow", "schedule", "postStatus", "makeSticker", "mergePdfs"]) {
  ok(
    `ShareView conditionally renders ${action}`,
    shareViewSource.includes(`actions.includes("${action}")`),
  );
}

finish();
