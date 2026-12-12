// WhatsApp and emoji keyboards can disagree on presentation (❤ vs ❤️).
// Keep skin tones, joiners, keycaps and the stored rule text intact.
function emojiKey(text) {
  return text.replaceAll("\uFE0F", "");
}

module.exports = { emojiKey };
