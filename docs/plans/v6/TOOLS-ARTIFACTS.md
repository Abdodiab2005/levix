# Shared Toolkit, media and artifacts

## Shared package format

Keep pure tool implementation separate from Levix permission/runtime layer and Toolbay's NestJS, billing, Redis and UI. Start with 2–3 reusable functions and fixtures from the reviewed Toolbay code or newly written logic; do not copy proprietary source without explicit relicensing permission and dependency review. A stable JSON manifest + JS/TS handler interface is enough; no service or framework requirement. Package exports must work offline with Node where possible, with separate browser/runtime adapters where needed. Public docs/examples and tests describe inputs, limits, outputs, cancellation and errors. Catalog must be generated from source of truth, not copied lists. Version the shared contract independently. Choose its repo/package hosting in A0 when reuse is proven, not another Levix product repository.

Illustrative descriptor (not an existing API):

```json
{"id":"pdf.merge","version":"1.0.0","inputSchema":{"type":"object","required":["inputs"]},"output":"artifact","runtime":["node"],"effects":["local-file"],"limits":{"profile":"document-small"}}
```

The shared handler receives validated streams/bytes and an explicitly scoped output handle. Levix wraps it with auth, entitlement, resource limits and artifact delivery. Toolbay supplies its own auth, billing and workspace. No shared database or service-specific credentials.

## Selection and priority

- PDF: merge, split by ranges, extract, rotate, reorder, image-to-PDF, PDF-to-image, metadata, native text extraction; compression with honest quality/size reporting. Arabic/English fonts, RTL and mixed-script rendering tests. OCR optional after native extraction, never report scanned content as extracted if unavailable.
- Documents: generate valid DOCX, XLSX (typed cells/formula allowlist and safe text), PDF, MD, TXT, CSV, JSON/YAML; PPTX and rich charts/templates stretch. User supplies content or AI creates typed structure. Existing !md still formats WhatsApp text, do not silently change semantics. Expose direct commands only for frequent tasks, remaining tools via catalog/AI/workflows.
- Media: verified local-first media resolver, image resizing/conversion/compression/metadata removal, audio extraction/convert/trim/voice note, video trim/compress/mute, retain native sound stickers and current !sticker behavior. Use supported FFmpeg and existing codecs; explain unsupported conversion.
- Text/data: JSON formatting/validation, JSON/CSV/YAML/XML conversion, count/cleanup/dedup, Markdown/WhatsApp, basic calculations, QR, unit/date tools. Do not indiscriminately port UI-driven Toolbay tools, password/secret tools in group contexts, unnecessary dataset services, or Pro processing.
- STT/TTS/OCR/translation: reuse existing capabilities; if AI required use BYOK. Toolbay Pro integration deferred.

Local WhatsApp files are only used with explicit user-granted SAF/MediaStore access and validated identity/size/hash where available; no private WhatsApp DB scraping. Fallback to current authorized download. Do not widen access to media because an AI mentions a filename. Missing/expired media produces a useful error, not fabricated data.

## Artifact lifecycle

Default: local to the running instance, not Leviro cloud. Android app-private files, desktop data directory, Docker persistent volume; remote Google Docs/Drive artifact only through explicit connector operation. Store small metadata in SQLite, bytes in scoped directories. Per-workspace byte/count/time limits with atomic temp -> validate -> finalize and startup cleanup. Content hash, MIME sniffing, safe filename, owner/channel/chat scope, lineage, revision, size, created/expiry/pin, status and opaque ID. Authorization is required on every read/edit/export/share; IDs are not bearer credentials. Original messages are not automatically archived. Only selected input files enter workspace; a workflow can intentionally bind selected inputs.

Proposed defaults to validate in A0: temporary artifacts expire after 7 days, pinned files retained until deletion (within disk limit); processing scratch deleted on completion/failure or recovery; history metadata bounded. Provide storage meter, configurable retention, delete/export/share and pin controls. Delete must clean revisions and references safely; prevent concurrent use-after-delete. Never follow symlinks outside workspace; defend ZIP bombs, nested archives, malformed XML, macros, formula injection, huge page/pixel counts, invalid encoding, path traversal, SSRF and remote active content. Use format-aware limits and sandbox untrusted parsing where feasible; no arbitrary code generation/execution, Office macros or external-link evaluation. Do not transmit user files to AI unless needed and authorized.

AI creates structured document/sheet/presentation parameters and calls functions; no shell, eval, generated executable script or arbitrary filesystem access. A tool result returns validated artifact ref; Core sends document bytes to authorized destination. A follow-up may revise a prior artifact in its own scope. External refs store provider identifiers with access checks; deletion locally must not automatically delete remote files.

## App links and UI

Use verified HTTPS Android App Links on levix.leviro.net with assetlinks.json for actual signing certificates; validate on supported Play and GitHub distributions. Proposed routes: /a/{opaqueId}, /settings/ai, /extensions/{id}, /jobs/{id}, /workflows/{id}, /plus. Avoid filenames/secrets/tokens in URLs, logs and link previews; no file upload implied. Only local instance resolves local files; different device/instance displays unavailable or explicit authorized import, never exposes bytes from server. Authenticated app/panel route checks instance, resource scope and user rights; URL opens a view, not an action. Avoid open redirects; link preview and web fallback contain no private metadata. App supports preview (format/platform dependent), export via safe provider/URI grants, external viewer, share and delete. Confirm deep link does not authorize send/delete. Provide accessible fallback for file types without native preview.

## Acceptance and packaging

Prototype actual Android arm64/armv7, npm, SEA and Docker with representative Arabic PDFs/documents, malformed/large samples, cancellation and low-memory storage. Use compatible dependencies, licence texts/notices and artifact scan; never pull incompatible browser/native code into every build or dynamically download executable engines in Play builds. Measure APK/AAB deltas, runtime memory, disk, processing time and failure limits before selecting libraries. If a heavyweight renderer is unavailable, expose a truthful unsupported status or defer it rather than introduce mandatory server uploads.
