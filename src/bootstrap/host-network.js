// Bridges Android host stdin network commands ("network online" / "network offline")
// to WhatsAppSession.setInternetOnline() without dropping commands that arrive
// before the session is constructed or racing with bootstrapCore() -> session.start().

export const NETWORK_OFFLINE_FLAG = "--levix-network-offline";

/** Initial network state from argv: offline only when the host passed the boot flag. */
export function initialOnlineFromArgv(argv = process.argv) {
  return !(Array.isArray(argv) && argv.includes(NETWORK_OFFLINE_FLAG));
}

export function createHostNetworkBridge({ initialOnline = true } = {}) {
  let online = !!initialOnline;
  let session = null;
  // Serialize setInternetOnline() calls in arrival order so a rapid
  // offline -> online pair tears down any dead socket before reconnecting.
  let chain = Promise.resolve();

  function enqueue(nextOnline) {
    online = !!nextOnline;
    if (!session?.setInternetOnline) return chain;
    const target = session;
    const value = online;
    const next = chain.then(async () => {
      if (target !== session) return;
      await target.setInternetOnline(value).catch(() => {});
    });
    chain = next;
    return next;
  }

  return {
    get online() {
      return online;
    },

    /** Handle one stdin line from the host. Returns a promise for known commands, else null. */
    handleLine(line) {
      const trimmed = String(line ?? "").trim();
      if (trimmed === "network offline") return enqueue(false);
      if (trimmed === "network online") return enqueue(true);
      return null;
    },

    /**
     * Attach the WhatsAppSession right after construction (before session.start()).
     * If a stdin command changed `online` after the session read initialOnline,
     * sync the session immediately through the serialized chain.
     */
    attachSession(nextSession) {
      session = nextSession || null;
      if (session?.setInternetOnline && session.isOnline !== online) {
        return enqueue(online);
      }
      return chain;
    },

    /** Await all queued setInternetOnline() transitions. */
    flush() {
      return chain;
    },
  };
}
