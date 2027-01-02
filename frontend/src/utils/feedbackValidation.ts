// file: frontend/src/utils/feedbackValidation.ts
// Client mirror of src/panel/feedback.cjs isValidContact().

const CONTACT_MAX = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_CHARS_RE = /^\+?[\d\s().-]+$/;

export function isValidFeedbackContact(value: string): boolean {
  const text = value.trim().slice(0, CONTACT_MAX);
  if (!text) return false;
  if (text.includes("@")) {
    if (text.includes("..")) return false;
    const at = text.indexOf("@");
    if (at < 1 || at > 64 || text.indexOf("@", at + 1) !== -1) return false;
    return EMAIL_RE.test(text);
  }
  if (!PHONE_CHARS_RE.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}
