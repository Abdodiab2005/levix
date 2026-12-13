// Text decoding helpers shared by the scrapers, the downloaders and the AI
// agent. Arabic is where every shortcut shows up, so this is the one place
// that knows how to turn "what the network gave us" into real characters.
//
// Four separate problems, four fixes:
//
//   1. charset          - a page served as windows-1256 (still common on Arab
//                         sites) decoded as UTF-8 is unreadable. decodeBuffer()
//                         reads the charset from the Content-Type header or the
//                         <meta charset> tag and decodes accordingly.
//   2. HTML entities    - Facebook happily emits `&#1575;&#1604;` and `&quot;`
//                         in og:title. Nothing downstream decoded those.
//   3. JS/JSON escapes  - the embedded JSON blobs carry `ال` and
//                         `\/`. Surrogate pairs (emoji) must survive.
//   4. mojibake         - UTF-8 bytes that were already decoded as latin1
//                         (the classic two-characters-per-letter soup).

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  laquo: "«",
  raquo: "»",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  euro: "€",
  pound: "£",
  times: "×",
  divide: "÷",
};

/** `&#1575;` / `&#x627;` / `&quot;` -> the real character. */
function decodeHtmlEntities(text) {
  if (!text || typeof text !== "string" || !text.includes("&")) return text;
  return text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    })
    .replace(/&#(\d+);/g, (match, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    })
    .replace(/&([a-z]+);/gi, (match, name) => {
      const value = NAMED_ENTITIES[name.toLowerCase()];
      return value === undefined ? match : value;
    });
}

/**
 * `ا`, `\xe9`, `\/`, `\n` -> the real character.
 * fromCharCode per unit keeps surrogate pairs (emoji) intact, because the two
 * halves are emitted next to each other and re-pair naturally.
 */
function decodeEscapes(text) {
  if (!text || typeof text !== "string" || !text.includes("\\")) return text;
  return text
    .replace(/\\u([0-9a-f]{4})/gi, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\r/g, "")
    .replace(/\\\//g, "/")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, "\\");
}

// The tell-tale pair that appears when UTF-8 bytes are decoded as latin1: a
// lead byte (0xC2-0xDF) followed by a continuation byte that landed in the
// latin1 supplement or the cp1252 punctuation block.
const MOJIBAKE_HINT = /[Â-ß][-¿–—‘-„†-•…‰‹›€™ŒœŠšŸŽžƒˆ˜]/;

function textScore(text) {
  let score = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    // Arabic block, ASCII letters/digits and plain punctuation are "good"
    if (code >= 0x0600 && code <= 0x06ff) score += 2;
    else if (code < 0x80) score += 1;
    // the latin1 supplement is what mojibake is made of
    else if (code >= 0x80 && code <= 0xff) score -= 2;
  }
  return score;
}

/** Recover text that was already mis-decoded as latin1. */
function repairMojibake(text) {
  if (!text || typeof text !== "string") return text;
  if (!MOJIBAKE_HINT.test(text)) return text;
  try {
    const repaired = Buffer.from(text, "binary").toString("utf8");
    if (repaired.includes("�")) return text;
    return textScore(repaired) > textScore(text) ? repaired : text;
  } catch {
    return text;
  }
}

// Plain spaces, tabs, non-breaking spaces, zero-width characters and the bidi
// marks Arabic pages are full of - all collapse to a single space.
const NOISE_SPACE = /[ \t ​-‏‪-‮﻿]+/g;

/** Everything above, in the order that actually works. */
function decodeText(text) {
  if (!text || typeof text !== "string") return text;
  let out = decodeEscapes(text);
  out = decodeHtmlEntities(out);
  out = repairMojibake(out);
  return out.replace(NOISE_SPACE, " ").trim();
}

/** Charset name from a Content-Type header and/or an HTML <meta> tag. */
function detectCharset(contentType, headSample) {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType || "");
  if (fromHeader) return fromHeader[1].toLowerCase();

  if (headSample) {
    const meta =
      /<meta[^>]+charset=["']?([\w-]+)/i.exec(headSample) ||
      /<meta[^>]+content=["'][^"']*charset=([\w-]+)/i.exec(headSample);
    if (meta) return meta[1].toLowerCase();
  }
  return "utf-8";
}

/**
 * Decode a response body with the right charset.
 * Node ships full ICU, so windows-1256 / iso-8859-6 (the two encodings Arabic
 * pages still use) decode natively; anything unknown falls back to UTF-8.
 */
function decodeBuffer(buffer, contentType) {
  if (!Buffer.isBuffer(buffer)) return String(buffer == null ? "" : buffer);

  // Sniff the first 2 KB as latin1 to find a <meta charset> without committing
  // to an encoding yet.
  const sample = buffer.subarray(0, 2048).toString("latin1");
  let charset = detectCharset(contentType, sample);
  if (charset === "utf8") charset = "utf-8";

  if (charset === "utf-8" || charset === "us-ascii" || charset === "ascii") {
    return buffer.toString("utf8");
  }

  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

// Elements whose content is code or styling, never page text.
const HIDDEN_ELEMENTS = new Set(["script", "style", "noscript"]);
// Closing tags that end a line of text.
const LINE_ENDS = new Set(["p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "br"]);
const TAG_NAME = /^(\/?)([a-z][^\s/]*)/;

/** Where the closing tag of a hidden element starts, or -1 when it has none. */
function closingTag(lower, name, from) {
  const marker = `</${name}`;
  for (let at = lower.indexOf(marker, from); at !== -1; at = lower.indexOf(marker, at + 1)) {
    const next = lower[at + marker.length];
    if (next === undefined || next === "/" || next === ">" || /\s/.test(next)) return at;
  }
  return -1;
}

/**
 * HTML -> readable plain text (used when the agent opens a page).
 *
 * One pass that only moves forward, so the cost is linear in the page size.
 * The regular expressions this replaces rescanned the rest of the page from
 * every `<`, `<!--` and `<script`, and a 640 KB page of `<script ` held the
 * bot for 34 seconds. An element that hides its content (script, style,
 * noscript) and never closes hides the rest of the page, as in a browser.
 */
function stripHtml(html) {
  if (!html || typeof html !== "string") return "";
  // Lowercasing ASCII letters only keeps every index equal to the original's.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const parts = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      parts.push(html.slice(at));
      break;
    }
    parts.push(html.slice(at, open));
    if (lower.startsWith("<!--", open)) {
      const close = lower.indexOf("-->", open + 4);
      parts.push(" ");
      at = close === -1 ? html.length : close + 3;
      continue;
    }
    const end = html.indexOf(">", open + 1);
    if (end === -1) {
      // No tag can close after this point, so the rest is text.
      parts.push(html.slice(open));
      break;
    }
    at = end + 1;
    const inner = lower.slice(open + 1, end);
    if (!inner) {
      parts.push("<>");
      continue;
    }
    const [, slash, name] = TAG_NAME.exec(inner) ?? [];
    if (name && !slash && HIDDEN_ELEMENTS.has(name)) {
      const close = closingTag(lower, name, at);
      parts.push(" ");
      if (close === -1) break;
      const closeEnd = html.indexOf(">", close);
      at = closeEnd === -1 ? html.length : closeEnd + 1;
      continue;
    }
    if (slash && LINE_ENDS.has(name) && inner.length === name.length + 1) parts.push("\n");
    else if (!slash && name === "br" && /^br\s*\/?$/.test(inner)) parts.push("\n");
    else parts.push(" ");
  }
  return decodeHtmlEntities(parts.join(""))
    .replace(NOISE_SPACE, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

module.exports = {
  decodeHtmlEntities,
  decodeEscapes,
  repairMojibake,
  decodeText,
  detectCharset,
  decodeBuffer,
  stripHtml,
};
