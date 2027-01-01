// Zero-fallback C++ proof for the filtered ICU 79.1 data library.
// Compiled against the host ICU 79.1 build and run with LD_LIBRARY_PATH on its
// libraries, which carry ONLY the filtered libicudata.so.79.1, proving:
//   1. Every locale and feature Levix depends on works without fallback.
//   2. Excluded locales/converters/features are genuinely absent (proving no
//      hidden fallback to system ICU).

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include <unicode/brkiter.h>
#include <unicode/coll.h>
#include <unicode/datefmt.h>
#include <unicode/dtptngen.h>
#include <unicode/idna.h>
#include <unicode/locid.h>
#include <unicode/normalizer2.h>
#include <unicode/numfmt.h>
#include <unicode/plurrule.h>
#include <unicode/reldatefmt.h>
#include <unicode/smpdtfmt.h>
#include <unicode/timezone.h>
#include <unicode/ucnv.h>
#include <unicode/unistr.h>
#include <unicode/ures.h>
#include <unicode/uversion.h>

static int failures = 0;

static void check(bool cond, const char* label, const std::string& detail = "") {
  if (cond) {
    std::printf("  PASS: %s\n", label);
    return;
  }
  failures += 1;
  if (detail.empty()) {
    std::fprintf(stderr, "  FAIL: %s\n", label);
  } else {
    std::fprintf(stderr, "  FAIL: %s (%s)\n", label, detail.c_str());
  }
}

static std::string toUtf8(const icu::UnicodeString& s) {
  std::string out;
  s.toUTF8String(out);
  return out;
}

static int countGraphemes(const char* localeId, const char* utf8Text) {
  UErrorCode status = U_ZERO_ERROR;
  std::unique_ptr<icu::BreakIterator> bi(
      icu::BreakIterator::createCharacterInstance(icu::Locale(localeId), status));
  if (U_FAILURE(status) || !bi) return -1;
  icu::UnicodeString text = icu::UnicodeString::fromUTF8(utf8Text);
  bi->setText(text);
  int count = 0;
  for (int32_t pos = bi->first(); pos != icu::BreakIterator::DONE; pos = bi->next()) {
    if (pos > 0) count += 1;
  }
  return count;
}

static void checkDateFormat(const char* localeId, const char* tzId, bool expectArabic) {
  UErrorCode status = U_ZERO_ERROR;
  std::unique_ptr<icu::DateFormat> df(icu::DateFormat::createDateTimeInstance(
      icu::DateFormat::kFull, icu::DateFormat::kShort, icu::Locale(localeId)));
  std::string label = std::string("DateFormat full+short ") + localeId + " @ " + tzId;
  if (!df) {
    check(false, label.c_str(), "createDateTimeInstance returned null");
    return;
  }
  std::unique_ptr<icu::TimeZone> tz(icu::TimeZone::createTimeZone(tzId));
  df->setTimeZone(*tz);
  // 2026-06-15T12:30:00Z
  UDate sample = 1781526600000.0;
  icu::UnicodeString out;
  df->format(sample, out);
  std::string utf8 = toUtf8(out);
  bool ok = !utf8.empty();
  if (expectArabic) {
    bool hasArabic = false;
    for (size_t i = 0; i + 1 < utf8.size(); i++) {
      unsigned char b = static_cast<unsigned char>(utf8[i]);
      if (b == 0xD8 || b == 0xD9 || b == 0xDA || b == 0xDB) {
        hasArabic = true;
        break;
      }
    }
    ok = ok && hasArabic;
  }
  check(ok, label.c_str(), utf8);

  // Skeleton with longGeneric timezone name (used by timezoneLabel.ts)
  status = U_ZERO_ERROR;
  std::unique_ptr<icu::DateTimePatternGenerator> dtpg(
      icu::DateTimePatternGenerator::createInstance(icu::Locale(localeId), status));
  icu::UnicodeString pattern = dtpg ? dtpg->getBestPattern("HHvvvv", status) : icu::UnicodeString();
  icu::SimpleDateFormat sdf(pattern, icu::Locale(localeId), status);
  sdf.setTimeZone(*tz);
  icu::UnicodeString tzOut;
  sdf.format(sample, tzOut);
  std::string tzUtf8 = toUtf8(tzOut);
  std::string tzLabel = std::string("TimeZone longGeneric ") + localeId + " @ " + tzId;
  check(U_SUCCESS(status) && !tzUtf8.empty(), tzLabel.c_str(), tzUtf8);
}

static void checkPlural(const char* localeId, double value, const char* expected) {
  UErrorCode status = U_ZERO_ERROR;
  std::unique_ptr<icu::PluralRules> pr(
      icu::PluralRules::forLocale(icu::Locale(localeId), status));
  std::string got = (U_SUCCESS(status) && pr) ? toUtf8(pr->select(value)) : "ERROR";
  std::string label = std::string("PluralRules ") + localeId + "(" + std::to_string((int)value) + ") == " + expected;
  check(U_SUCCESS(status) && got == expected, label.c_str(), got);
}

static void checkConverter(const char* charset, const unsigned char* bytes, size_t len, const char* expectedUtf8) {
  UErrorCode status = U_ZERO_ERROR;
  UConverter* cnv = ucnv_open(charset, &status);
  std::string label = std::string("Converter ") + charset;
  if (U_FAILURE(status) || !cnv) {
    check(false, label.c_str(), u_errorName(status));
    return;
  }
  UChar target[128];
  int32_t ulen = ucnv_toUChars(cnv, target, 128, reinterpret_cast<const char*>(bytes), static_cast<int32_t>(len), &status);
  ucnv_close(cnv);
  std::string got = U_SUCCESS(status) ? toUtf8(icu::UnicodeString(target, ulen)) : u_errorName(status);
  check(U_SUCCESS(status) && got == expectedUtf8, label.c_str(), got);
}

int main() {
  std::printf("ICU version: %s (major %d)\n", U_ICU_VERSION, U_ICU_VERSION_MAJOR_NUM);
  check(U_ICU_VERSION_MAJOR_NUM == 79, "ICU major version is 79");

  // 1. DateTimeFormat + Time zones across all shipped locales
  checkDateFormat("en", "UTC", false);
  checkDateFormat("en_US", "America/New_York", false);
  checkDateFormat("en_GB", "Africa/Cairo", false);
  checkDateFormat("ar", "Africa/Cairo", true);
  checkDateFormat("ar_EG", "Africa/Cairo", true);
  checkDateFormat("ar_EG", "Asia/Riyadh", true);
  checkDateFormat("es_419", "America/Mexico_City", false);
  checkDateFormat("pt_BR", "America/Sao_Paulo", false);

  // Verify IANA timezone DST offset calculation (Africa/Cairo summer = UTC+3, winter = UTC+2)
  {
    std::unique_ptr<icu::TimeZone> cairo(icu::TimeZone::createTimeZone("Africa/Cairo"));
    int32_t raw = 0, dst = 0;
    UErrorCode status = U_ZERO_ERROR;
    // 2026-01-15T12:00:00Z (winter)
    cairo->getOffset(1768478400000.0, false, raw, dst, status);
    check(U_SUCCESS(status) && raw == 2 * 3600 * 1000, "Africa/Cairo raw offset is UTC+2");
    // 2026-07-15T12:00:00Z (summer)
    cairo->getOffset(1784116800000.0, false, raw, dst, status);
    check(U_SUCCESS(status) && (raw + dst) == 3 * 3600 * 1000, "Africa/Cairo summer DST offset is UTC+3");
  }

  // 2. PluralRules (including all 6 Arabic plural categories)
  checkPlural("en", 1, "one");
  checkPlural("en", 2, "other");
  checkPlural("ar", 0, "zero");
  checkPlural("ar", 1, "one");
  checkPlural("ar", 2, "two");
  checkPlural("ar", 3, "few");
  checkPlural("ar", 11, "many");
  checkPlural("ar", 100, "other");
  checkPlural("es_419", 1, "one");
  checkPlural("es_419", 2, "other");
  checkPlural("pt_BR", 0, "one");
  checkPlural("pt_BR", 1, "one");
  checkPlural("pt_BR", 2, "other");

  // 3. NumberFormat
  {
    UErrorCode status = U_ZERO_ERROR;
    std::unique_ptr<icu::NumberFormat> nf(icu::NumberFormat::createInstance(icu::Locale("en_US"), status));
    icu::UnicodeString out;
    if (nf) nf->format(static_cast<int64_t>(1234567), out);
    check(U_SUCCESS(status) && toUtf8(out) == "1,234,567", "NumberFormat en_US 1,234,567", toUtf8(out));

    for (const char* loc : {"en", "ar", "es_419", "pt_BR"}) {
      status = U_ZERO_ERROR;
      std::unique_ptr<icu::NumberFormat> lnf(icu::NumberFormat::createInstance(icu::Locale(loc), status));
      icu::UnicodeString lout;
      if (lnf) lnf->format(static_cast<int64_t>(42000), lout);
      std::string label = std::string("NumberFormat ") + loc;
      check(U_SUCCESS(status) && !toUtf8(lout).empty(), label.c_str(), toUtf8(lout));
    }
  }

  // 4. RelativeDateTimeFormatter
  for (const char* loc : {"en", "ar", "es_419", "pt_BR"}) {
    UErrorCode status = U_ZERO_ERROR;
    icu::RelativeDateTimeFormatter rdtf(icu::Locale(loc), status);
    icu::UnicodeString out;
    rdtf.format(2, UDAT_DIRECTION_LAST, UDAT_RELATIVE_HOURS, out, status);
    std::string label = std::string("RelativeDateTimeFormatter ") + loc;
    check(U_SUCCESS(status) && !toUtf8(out).empty(), label.c_str(), toUtf8(out));
  }

  // 5. BreakIterator (grapheme segmentation for Intl.Segmenter)
  check(countGraphemes("en", "a\xCC\x81") == 1, "Grapheme combining accent == 1");
  check(countGraphemes("en", "\xF0\x9F\x91\xA8\xE2\x80\x8D\xF0\x9F\x91\xA9\xE2\x80\x8D\xF0\x9F\x91\xA7") == 1,
        "Grapheme ZWJ family emoji == 1");
  check(countGraphemes("en", "\xF0\x9F\x87\xAA\xF0\x9F\x87\xAC") == 1, "Grapheme flag emoji == 1");
  check(countGraphemes("ar", "\xD9\x85\xD9\x8E\xD8\xB1\xD9\x92\xD8\xAD\xD9\x8E\xD8\xA8\xD9\x8B\xD8\xA7") == 5,
        "Grapheme Arabic with harakat == 5");

  // 6. Collator (root + UI languages)
  for (const char* loc : {"root", "en", "ar", "es_419", "pt_BR"}) {
    UErrorCode status = U_ZERO_ERROR;
    std::unique_ptr<icu::Collator> coll(icu::Collator::createInstance(icu::Locale(loc), status));
    bool ok = U_SUCCESS(status) && coll &&
              coll->compare(icu::UnicodeString::fromUTF8("alpha"), icu::UnicodeString::fromUTF8("beta")) == UCOL_LESS;
    std::string label = std::string("Collator ") + loc;
    check(ok, label.c_str(), u_errorName(status));
  }

  // 7. IDNA / UTS46
  {
    UErrorCode status = U_ZERO_ERROR;
    std::unique_ptr<icu::IDNA> idna(icu::IDNA::createUTS46Instance(UIDNA_DEFAULT, status));
    icu::IDNAInfo info;
    std::string ascii;
    icu::StringByteSink<std::string> asciiSink(&ascii);
    if (idna) idna->nameToASCII_UTF8("\xD9\x85\xD8\xAB\xD8\xA7\xD9\x84.\xD9\x85\xD8\xB5\xD8\xB1", asciiSink, info, status);
    check(U_SUCCESS(status) && !info.hasErrors() && ascii == "xn--mgbh0fb.xn--wgbh1c",
          "IDNA UTS46 Arabic domain -> ASCII", ascii);

    std::string unicode;
    icu::StringByteSink<std::string> uniSink(&unicode);
    if (idna) idna->nameToUnicodeUTF8("xn--mgbh0fb.xn--wgbh1c", uniSink, info, status);
    check(U_SUCCESS(status) && !info.hasErrors() &&
              unicode == "\xD9\x85\xD8\xAB\xD8\xA7\xD9\x84.\xD9\x85\xD8\xB5\xD8\xB1",
          "IDNA UTS46 Punycode -> Arabic", unicode);
  }

  // 8. Normalization (NFC, NFD, NFKC, NFKD)
  {
    UErrorCode status = U_ZERO_ERROR;
    const icu::Normalizer2* nfc = icu::Normalizer2::getNFCInstance(status);
    icu::UnicodeString out = nfc ? nfc->normalize(icu::UnicodeString::fromUTF8("e\xCC\x81"), status) : icu::UnicodeString();
    check(U_SUCCESS(status) && toUtf8(out) == "\xC3\xA9", "Normalizer2 NFC", toUtf8(out));

    status = U_ZERO_ERROR;
    const icu::Normalizer2* nfkc = icu::Normalizer2::getNFKCInstance(status);
    icu::UnicodeString kout = nfkc ? nfkc->normalize(icu::UnicodeString::fromUTF8("\xEF\xAC\x81"), status) : icu::UnicodeString();
    check(U_SUCCESS(status) && toUtf8(kout) == "fi", "Normalizer2 NFKC", toUtf8(kout));
  }

  // 9. Needed Converters (UTF-8, windows-1256, iso-8859-6, windows-1252, iso-8859-1, iso-8859-15)
  {
    const unsigned char w1256[] = {0xE3, 0xD1, 0xCD, 0xC8, 0xC7}; // مرحبا
    checkConverter("windows-1256", w1256, sizeof(w1256), "\xD9\x85\xD8\xB1\xD8\xAD\xD8\xA8\xD8\xA7");
    const unsigned char iso8859_6[] = {0xE5, 0xD1, 0xCD, 0xC8, 0xC7}; // مرحبا
    checkConverter("iso-8859-6", iso8859_6, sizeof(iso8859_6), "\xD9\x85\xD8\xB1\xD8\xAD\xD8\xA8\xD8\xA7");
    const unsigned char w1252[] = {0x80, 0xE9}; // €é
    checkConverter("windows-1252", w1252, sizeof(w1252), "\xE2\x82\xAC\xC3\xA9");
    const unsigned char iso8859_1[] = {0xE9}; // é
    checkConverter("iso-8859-1", iso8859_1, sizeof(iso8859_1), "\xC3\xA9");
    const unsigned char iso8859_15[] = {0xA4}; // €
    checkConverter("iso-8859-15", iso8859_15, sizeof(iso8859_15), "\xE2\x82\xAC");
  }

  // 10. Negative checks: prove excluded data is genuinely absent (no system ICU fallback!)
  {
    UErrorCode status = U_ZERO_ERROR;
    UConverter* cjk = ucnv_open("gb18030", &status);
    if (cjk) ucnv_close(cjk);
    check(U_FAILURE(status), "Negative: gb18030 converter is excluded", u_errorName(status));

    status = U_ZERO_ERROR;
    UResourceBundle* ja = ures_openDirect(nullptr, "ja", &status);
    if (ja) ures_close(ja);
    check(U_FAILURE(status), "Negative: ja locale bundle is excluded", u_errorName(status));

    // A tree is the package name, '-' and the tree. The collation tree ships, so
    // opening it shows the rbnf failure below is not a misspelled path.
    status = U_ZERO_ERROR;
    UResourceBundle* coll = ures_openDirect(U_ICUDATA_NAME "-coll", "root", &status);
    if (coll) ures_close(coll);
    check(U_SUCCESS(status), "Control: the coll tree opens by its path", u_errorName(status));

    status = U_ZERO_ERROR;
    UResourceBundle* rbnf = ures_openDirect(U_ICUDATA_NAME "-rbnf", "en", &status);
    if (rbnf) ures_close(rbnf);
    check(U_FAILURE(status), "Negative: rbnf tree is excluded", u_errorName(status));
  }

  if (failures > 0) {
    std::fprintf(stderr, "FAILED: %d ICU checks failed\n", failures);
    return 1;
  }
  std::printf("ALL ICU 79.1 FILTERED DATA CHECKS PASSED\n");
  return 0;
}
