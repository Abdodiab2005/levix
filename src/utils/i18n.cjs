// The language the bot answers in.
//
// New replies use keyed catalog messages through t(). Older replies use
// `tr("Done.", "تم.")`, which answers in English for pt-BR and es-419.
// The choice is made once per incoming message, before any handler runs, and
// AsyncLocalStorage carries it through everything that message causes: the
// helpers deep inside a command, the status line it edits, a timer it starts.
// Nothing has to pass a `lang` argument around.
//
//   bot_language = ar | en | pt-BR | es-419   that language, always
//   bot_language = auto      the language the message is written in:
//                            Arabic letters          -> Arabic
//                            English words, other than the command's own
//                            syntax (`add`, `on`, `list`, ...) -> English
//                            a bare command (`!ping`, `!kick @x`) -> Arabic
//
// A bare command carries no language of its own, and Arabic is what the bot
// has always answered in, so an operator on the default setting sees no change
// until someone actually writes to it in English. Outside any message (a
// scheduled send, a member joining a group) there is nothing to detect, and
// auto means Arabic there too.

const { AsyncLocalStorage } = require("node:async_hooks");
const settings = require("../config/settings.cjs");
const { escapeParam } = require("../messaging/escape.cjs");
const { validateOverride } = require("../extensions/templateKeys.cjs");

const scope = new AsyncLocalStorage();
const FIXED_LANGUAGES = new Set(["ar", "en", "pt-BR", "es-419"]);

function normalizeLocale(value) {
  if (typeof value !== "string") return null;
  const language = value.trim().replaceAll("_", "-").split("-")[0].toLowerCase();
  if (language === "ar") return "ar";
  if (language === "pt") return "pt-BR";
  if (language === "es") return "es-419";
  if (language === "en") return "en";
  return null;
}

let templateOverride = null;

function setTemplateOverride(fn) {
  templateOverride = typeof fn === "function" ? fn : null;
}

function createTranslator(catalog, { getLocale, warn } = {}) {
  const pluralRules = new Map();
  const warned = new Set();
  return (key, params = {}) => {
    const locale = getLocale?.() || "en";
    const messages = catalog.messages || {};
    let value = messages[locale]?.[key] ?? messages.en?.[key];
    let escapeParams = false;
    if (
      templateOverride &&
      typeof key === "string" &&
      key.startsWith("bot.") &&
      typeof value === "string"
    ) {
      try {
        const next = templateOverride(key, locale);
        if (typeof next === "string" && validateOverride(key, next).ok) {
          value = next;
          escapeParams = true;
        }
      } catch {
        // A hook that throws leaves the catalog text in place.
      }
    }
    if (value === undefined) {
      if (!warned.has(key)) {
        warned.add(key);
        warn?.(key);
      }
      return key;
    }
    if (value && typeof value === "object") {
      let rules = pluralRules.get(locale);
      if (!rules) {
        rules = new Intl.PluralRules(locale);
        pluralRules.set(locale, rules);
      }
      value = value[rules.select(Number(params.count))] ?? value.other;
    }
    return String(value).replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (token, name) => {
      if (!Object.hasOwn(params, name)) return token;
      const raw = String(params[name]);
      return escapeParams ? escapeParam(raw) : raw;
    });
  };
}

const ARABIC_LETTERS = /[\u0621-\u064A\u0671-\u06D3\u06FA-\u06FF]/;
const LATIN_WORD = /[a-z][a-z'’-]*/gi;
// A whole token made of letters. `3fa85f64-…` (an id), `2d6`, `10pm` are not
// words in any language.
const ENGLISH_WORD = /^[a-z][a-z'’-]*[a-z]$/i;
// Punctuation trimmed off both ends of a token before it is judged.
const EDGE_CHAR = /[\s.,!?:;()"'`[\]{}<>|*_~]/;
const URL_MARKERS = ["http://", "https://", "www."];

// Every function below runs once per incoming WhatsApp message on text a
// stranger chose, so each is one pass over the text. Regular expressions that
// backtrack over a token (`\S+@\S+`, an unanchored `[...]+$`) cost seconds
// on a 65,536-character message.

function trimEdges(token) {
  let start = 0;
  let end = token.length;
  while (start < end && EDGE_CHAR.test(token[start])) start += 1;
  while (end > start && EDGE_CHAR.test(token[end - 1])) end -= 1;
  return token.slice(start, end);
}

/**
 * What is left of one whitespace-free token once links, mentions and e-mail
 * addresses are taken out. A token with an inner `@` (an address) or a leading
 * `@` (a mention) goes entirely. A link goes from its `http://`, `https://` or
 * `www.` to the end of the token, so `عربي:https://example.com` keeps `عربي:`.
 */
function wordsPart(token) {
  if (token.slice(1, -1).includes("@") || (token.length > 1 && token[0] === "@")) return "";
  // ASCII letters only: the markers are ASCII, and toLowerCase() on letters
  // such as İ adds code units, which would move the cut.
  const lower = token.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  let cut = -1;
  for (const marker of URL_MARKERS) {
    let at = lower.indexOf(marker);
    // A marker needs something after it to be a link.
    while (at !== -1 && at + marker.length >= token.length) at = -1;
    if (at !== -1 && (cut === -1 || at < cut)) cut = at;
  }
  return cut === -1 ? token : token.slice(0, cut);
}

/** The configured language, or null for "auto". */
function configuredLang() {
  const setting = settings.get("bot_language");
  return FIXED_LANGUAGES.has(setting) ? setting : null;
}

/**
 * The language to answer `text` in.
 *
 * @param {string} text   what the person wrote (for a command: the part after
 *                        the command name)
 * @param {object} [options]
 * @param {Iterable<string>} [options.syntax] words that are the command's own
 *                        syntax rather than language — see syntaxWords()
 */
function detectLang(text = "", { syntax = [] } = {}) {
  const fixed = configuredLang();
  if (fixed) return fixed;

  const tokens = String(text || "")
    .split(/\s+/)
    .map(wordsPart)
    .filter(Boolean);
  if (tokens.some((token) => ARABIC_LETTERS.test(token))) return "ar";

  const ignore = new Set([...syntax].map((word) => String(word).toLowerCase()));
  const words = tokens
    .map((token) => trimEdges(token).toLowerCase())
    .filter((token) => ENGLISH_WORD.test(token) && !ignore.has(token));
  return words.length ? "en" : "ar";
}

/**
 * The Latin words that are part of a command's syntax: its name, its aliases,
 * the literal keywords in its usage (`add`, `on|off`, `global`, `--multi`)
 * and any `keywords` it declares.
 * The Arabic usage is where those keywords live on their own — its
 * placeholders are Arabic — so it is the one read.
 */
function syntaxWords(command, aliases = command?.aliases || []) {
  const words = new Set();
  const add = (text) => {
    for (const word of String(text || "").match(LATIN_WORD) || []) words.add(word.toLowerCase());
  };
  add(command?.name);
  for (const alias of aliases || []) add(alias);
  const usage = command?.usage;
  add(typeof usage === "string" ? usage : usage?.ar || usage?.en);
  // Synonyms a command accepts but doesn't list in its usage (`grant`, `me`).
  for (const keyword of command?.keywords || []) add(keyword);
  return words;
}

/**
 * The language to answer a command in, judged on its arguments. A command
 * whose arguments are never language — a city name `!prayer` wants in English,
 * a link — sets `neutralArgs` and is answered like a bare command.
 */
function langForCommand(command, args = [], aliases = command?.aliases || []) {
  const text = command?.neutralArgs ? "" : args.join(" ");
  return detectLang(text, { syntax: syntaxWords(command, aliases) });
}

/** Run `fn` with replies in `lang`. Returns what `fn` returns. */
function withLang(lang, fn) {
  return scope.run(FIXED_LANGUAGES.has(lang) ? lang : "ar", fn);
}

/** The language of the message being answered right now. */
function currentLang() {
  return scope.getStore() || configuredLang() || "ar";
}

// ar and en keep the tags listschedules and warns already passed to Intl.
const INTL_TAGS = {
  ar: "ar-EG",
  en: "en-GB",
  "pt-BR": "pt-BR",
  "es-419": "es-419",
};

/**
 * Intl locale for a reply language.
 * With no argument, this follows the current reply language.
 */
function intlTag(lang) {
  let code;
  if (lang === undefined) code = currentLang();
  else if (FIXED_LANGUAGES.has(lang)) code = lang;
  else code = normalizeLocale(lang) || "en";
  return INTL_TAGS[code] || "en-GB";
}

/** Pick the reply for the current message. */
function tr(en, ar) {
  return currentLang() === "ar" ? ar : en;
}

const t = createTranslator(require("../i18n/catalog.generated.cjs"), {
  getLocale: currentLang,
  warn: (key) => {
    try {
      require("./logger.cjs").warn({ key }, "Missing bot translation");
    } catch {
      // Translation lookup must still work during early startup.
    }
  },
});

module.exports = {
  normalizeLocale,
  createTranslator,
  setTemplateOverride,
  t,
  configuredLang,
  detectLang,
  syntaxWords,
  langForCommand,
  withLang,
  currentLang,
  intlTag,
  tr,
};
