// Merge two real PDFs through the panel of a packaged build. The merge runs in
// a worker thread, which is what a package breaks first.
//
// It uses only Node, because the Docker job installs no packages on the host.
//
//   node scripts/pdf-probe.mjs <panel url> <password>

import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { pdf } from "../tests/pdf-fixture.mjs";

/** Page widths found in a PDF, also inside compressed object streams. */
function pageWidths(bytes) {
  const texts = [bytes.toString("latin1")];
  for (const match of texts[0].matchAll(/stream\r?\n/g)) {
    if (texts[0].slice(match.index - 3, match.index) === "end") continue;
    const start = match.index + match[0].length;
    const end = texts[0].indexOf("endstream", start);
    try {
      texts.push(inflateSync(bytes.subarray(start, end)).toString("latin1"));
    } catch {
      // A stream that is not compressed with Flate.
    }
  }
  return texts.flatMap((text) =>
    [...text.matchAll(/\/MediaBox\s*\[\s*0 0 (\d+)/g)].map((match) => Number(match[1])),
  );
}

export async function verifyPdfMerge(base, cookie, ok) {
  const api = `${base}/dashboard/api/pdf`;
  const headers = { cookie, origin: base };
  const form = new FormData();
  for (const bytes of [await pdf(2, 410), await pdf(1, 200)])
    form.append("files", new Blob([bytes], { type: "application/pdf" }), "input.pdf");
  const merged = await fetch(`${api}/merge`, { method: "POST", headers, body: form });
  const result = await merged.json();
  if (!ok("two PDFs merge", merged.status === 200 && result.ok, JSON.stringify(result))) return;
  const file = await fetch(`${api}/download/${encodeURIComponent(result.artifact)}`, { headers });
  const bytes = Buffer.from(await file.arrayBuffer());
  const widths = pageWidths(bytes).sort((a, b) => a - b);
  ok(
    "…and the download has all three pages",
    bytes.subarray(0, 5).toString() === "%PDF-" && widths.join() === "200,410,411",
    `${bytes.length} bytes, page widths ${widths}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, password] = process.argv.slice(2);
  const login = await fetch(`${base}/login`, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({ password }),
  });
  const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]);
  await verifyPdfMerge(base, cookie.join("; "), (label, passed, detail) => {
    if (!passed) process.exitCode = 1;
    console.log(`  ${passed ? "ok   " : "FAIL "} ${label}${passed ? "" : `: ${detail}`}`);
    return passed;
  });
}
