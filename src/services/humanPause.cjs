// Persistent per-chat human takeover pause — either implicit (when the owner
// replies manually in a private chat and `human_pause_minutes > 0`) or explicit
// (!stop / !resume). Stored in SQLite (src/db/store.cjs) so a reconnect or
// restart mid-conversation does not silently wake automated replies back up.

const store = require("../db/store.cjs");

function isChatPaused(chatId) {
  return store.isChatPausedInStore(chatId);
}

function getChatPause(chatId) {
  return store.getChatPause(chatId);
}

/**
 * Pause automated replies for `chatId`.
 * `minutes <= 0` pauses indefinitely (cleared only by `unpauseChat` / `!resume`).
 * An existing indefinite pause (!stop) is never downgraded by a timed auto-pause.
 */
function pauseChat(chatId, minutes, reason = "") {
  const existing = getChatPause(chatId);
  if (existing && existing.paused_until === store.INDEFINITE_PAUSE && minutes > 0) {
    return;
  }
  const pausedUntil = minutes > 0 ? Date.now() + minutes * 60 * 1000 : store.INDEFINITE_PAUSE;
  const label = reason || (minutes > 0 ? `Auto-pause (${minutes} min)` : "Paused manually");
  store.setChatPause(chatId, pausedUntil, label);
}

function unpauseChat(chatId) {
  store.clearChatPause(chatId);
}

function clearAllPauses() {
  store.clearAllChatPauses();
}

module.exports = { isChatPaused, getChatPause, pauseChat, unpauseChat, clearAllPauses };
