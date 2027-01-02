#!/usr/bin/env node
// Verifies every Intl, toLocale*, Segmenter, TextDecoder, URL/IDNA, Unicode
// normalization and localeCompare usage found in Levix against Node 24.
// Run locally or in CI with NODE_ICU_DATA pointing at the filtered icudt79l.dat.

import assert from "node:assert/strict";
import { domainToASCII, domainToUnicode } from "node:url";

const SAMPLE = new Date("2026-06-15T12:30:00.000Z");

// 1. Intl.Segmenter (grapheme) — src/automation/rules.cjs, src/stickers/library.cjs,
//    src/extensions/autoReplyAck.cjs, frontend/src/utils/stickerLimits.ts, reactionRules.ts
{
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const count = (s) => [...seg.segment(s)].length;
  assert.equal(count("a\u0301"), 1, "combining mark is 1 grapheme");
  assert.equal(count("👨‍👩‍👧"), 1, "ZWJ family emoji is 1 grapheme");
  assert.equal(count("🇪🇬"), 1, "flag emoji is 1 grapheme");
  assert.equal(count("مَرْحَبًا"), 5, "Arabic with harakat is 5 graphemes");
}

// 2. Intl.PluralRules — src/utils/i18n.cjs, src/utils/recurrence.cjs, scripts/i18n.mjs,
//    frontend/src/utils/moderationText.ts, recipientLabel.ts
{
  const ar = new Intl.PluralRules("ar");
  assert.equal(ar.select(0), "zero");
  assert.equal(ar.select(1), "one");
  assert.equal(ar.select(2), "two");
  assert.equal(ar.select(3), "few");
  assert.equal(ar.select(11), "many");
  assert.equal(ar.select(100), "other");
  assert.deepEqual(
    new Set(ar.resolvedOptions().pluralCategories),
    new Set(["zero", "one", "two", "few", "many", "other"]),
  );

  const en = new Intl.PluralRules("en");
  assert.equal(en.select(1), "one");
  assert.equal(en.select(2), "other");

  const es = new Intl.PluralRules("es-419");
  assert.equal(es.select(1), "one");
  assert.equal(es.select(2), "other");

  const pt = new Intl.PluralRules("pt-BR");
  assert.equal(pt.select(0), "one");
  assert.equal(pt.select(1), "one");
  assert.equal(pt.select(2), "other");
}

// 3. Intl.DateTimeFormat & toLocale* across all shipped locales + time zones
//    src/config/settings.cjs, src/utils/datetime.cjs, src/utils/recurrence.cjs,
//    src/commands/{prayer,debt,listschedules}.cjs, src/commands/group/warns.cjs,
//    src/services/{aiAgent,aiTools}.cjs, frontend/src/utils/{timezoneLabel,recipientLabel}.ts
{
  for (const tz of [
    "UTC",
    "Africa/Cairo",
    "Asia/Riyadh",
    "Europe/London",
    "America/New_York",
    "America/Mexico_City",
    "America/Sao_Paulo",
  ]) {
    const valid = new Intl.DateTimeFormat("en", { timeZone: tz }).format(SAMPLE);
    assert.ok(valid.length > 0, `valid timezone ${tz}`);
  }

  // en-US wall clock parts (src/utils/datetime.cjs)
  const usParts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Cairo",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(SAMPLE)
      .map((p) => [p.type, p.value]),
  );
  assert.equal(usParts.year, "2026");
  assert.equal(usParts.month, "06");
  assert.equal(usParts.day, "15");
  assert.equal(usParts.hour, "15"); // Africa/Cairo summer DST UTC+3

  // en-GB DD-MM-YYYY (src/commands/prayer.cjs)
  const gbParts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Cairo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    })
      .formatToParts(SAMPLE)
      .map((p) => [p.type, p.value]),
  );
  assert.equal(`${gbParts.day}-${gbParts.month}-${gbParts.year}`, "15-06-2026");

  // ar-EG full/short (src/services/aiAgent.cjs, aiTools.cjs)
  const arFull = new Intl.DateTimeFormat("ar-EG", {
    timeZone: "Africa/Cairo",
    dateStyle: "full",
    timeStyle: "short",
  }).format(SAMPLE);
  assert.match(arFull, /[\u0600-\u06FF]/, "ar-EG formats in Arabic");

  // recurrence.cjs + debt/warns/listschedules across all INTL_TAGS
  for (const tag of ["ar-EG", "en-GB", "es-419", "pt-BR"]) {
    const med = new Intl.DateTimeFormat(tag, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Africa/Cairo",
    }).format(SAMPLE);
    assert.ok(med.length > 0, `medium/short ${tag}`);
    assert.ok(SAMPLE.toLocaleString(tag, { timeZone: "Africa/Cairo" }).length > 0);
    assert.ok(SAMPLE.toLocaleDateString(tag).length > 0);
    assert.ok(SAMPLE.toLocaleTimeString(tag).length > 0);

    // longGeneric + longOffset timezone labels (frontend/src/utils/timezoneLabel.ts)
    for (const timeZoneName of ["longGeneric", "longOffset"]) {
      const parts = new Intl.DateTimeFormat(tag, {
        timeZone: "Africa/Cairo",
        hour: "2-digit",
        timeZoneName,
      }).formatToParts(SAMPLE);
      const tzPart = parts.find((p) => p.type === "timeZoneName")?.value?.trim();
      assert.ok(tzPart && tzPart.length > 0, `${tag} ${timeZoneName}`);
    }
  }
}

// 4. Number formatting — src/commands/calc.cjs, frontend/src/views/autoDelete/AutoDeleteView.tsx
{
  assert.equal((1234567).toLocaleString("en-US"), "1,234,567");
  for (const tag of ["en", "ar", "es-419", "pt-BR"]) {
    assert.ok(new Intl.NumberFormat(tag).format(12345).length > 0);
  }
}

// 5. Intl.RelativeTimeFormat — frontend/src/components/ui/relative-time.tsx
{
  for (const tag of ["en", "ar", "es-419", "pt-BR"]) {
    const rel = new Intl.RelativeTimeFormat(tag, { numeric: "auto" }).format(-2, "hour");
    assert.ok(rel.length > 0, `RelativeTimeFormat ${tag}`);
  }
}

// 6. Intl.Collator & String.prototype.localeCompare — src/services/aiDocs.cjs,
//    src/handlers/command.handler.js, src/commands/help.cjs, frontend views
{
  assert.ok("a".localeCompare("b") < 0);
  for (const tag of ["en", "ar", "es-419", "pt-BR"]) {
    const coll = new Intl.Collator(tag, { sensitivity: "base" });
    assert.ok(coll.compare("alpha", "beta") < 0, `Collator ${tag}`);
    assert.ok("alpha".localeCompare("beta", tag, { sensitivity: "base" }) < 0);
  }
}

// 7. IDNA / UTS46 — URL parsing
{
  assert.equal(domainToASCII("مثال.مصر"), "xn--mgbh0fb.xn--wgbh1c");
  assert.equal(domainToUnicode("xn--mgbh0fb.xn--wgbh1c"), "مثال.مصر");
  assert.equal(new URL("https://مثال.مصر/path").hostname, "xn--mgbh0fb.xn--wgbh1c");
}

// 8. Unicode normalization & RegExp \p{M} — src/services/aiDocs.cjs, backup/format.cjs,
//    stickers/library.cjs, autoDelete.cjs, recurrence.cjs, legal/document.cjs
{
  assert.equal("e\u0301".normalize("NFC"), "\u00e9");
  assert.equal("\u00e9".normalize("NFD"), "e\u0301");
  assert.equal("\uFB01".normalize("NFKC"), "fi");
  assert.equal("مَرْحَبًا".normalize("NFKD").replace(/\p{M}/gu, ""), "مرحبا");
}

// 9. TextDecoder legacy converters — @leviro/toolkit-text (linkPreview.cjs, aiTools.cjs)
{
  const w1256 = new Uint8Array([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]);
  assert.equal(new TextDecoder("windows-1256").decode(w1256), "مرحبا");

  const iso6 = new Uint8Array([0xe5, 0xd1, 0xcd, 0xc8, 0xc7]);
  assert.equal(new TextDecoder("iso-8859-6").decode(iso6), "مرحبا");

  const w1252 = new Uint8Array([0x80, 0xe9]);
  assert.equal(new TextDecoder("windows-1252").decode(w1252), "€é");

  const iso15 = new Uint8Array([0xa4]);
  assert.equal(new TextDecoder("iso-8859-15").decode(iso15), "€");

  assert.equal(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from("مرحبا", "utf8")),
    "مرحبا",
  );
}

console.log(
  `ICU feature check OK (node ${process.version}, icu ${process.versions.icu}` +
    `${process.env.NODE_ICU_DATA ? `, NODE_ICU_DATA=${process.env.NODE_ICU_DATA}` : ""})`,
);
