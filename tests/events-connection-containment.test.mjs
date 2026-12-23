// The connection.update bookkeeping (reactions.open/close, roster close) runs
// inside Baileys' emitter chain: a throw there escapes to the emitter and can
// stop the whole bot (security audit F-16bfe43f89).

import { EventEmitter } from "node:events";
import { equal, finish, section, useTempDataDir } from "./harness.mjs";

useTempDataDir("levix-events-containment");
const { setupEventListeners } = await import("../src/core/events.js");

section("connection bookkeeping cannot kill the process (F-16bfe43f89)");
{
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const ev = new EventEmitter();
  const ws = new EventEmitter();
  const sock = { ev, ws, user: { id: "201234567890@s.whatsapp.net" } };
  let opens = 0;
  let updates = 0;
  const intake = {
    open() {
      opens += 1;
      throw new Error("SQLITE_IOERR in reactions.open");
    },
    close() {
      throw new Error("SQLITE_IOERR in reactions.close");
    },
  };
  const dispose = setupEventListeners(sock, {
    automation: { intake },
    onConnectionUpdate: () => {
      updates += 1;
    },
  });

  // Pre-fix this emit throws straight back at the caller, exactly as it would
  // for Baileys' own emitter — the process dies mid-reconnect.
  ev.emit("connection.update", { connection: "open" });
  equal("open() ran", opens, 1);
  await tick();
  equal("the session handler still saw the open", updates, 1);

  ev.emit("connection.update", { connection: "close" });
  await tick();
  equal("the close still reached the handler", updates, 2);

  ev.emit("connection.update", { connection: "open" });
  await tick();
  equal("bookkeeping keeps running after failures", opens, 2);
  equal("and every update is delivered", updates, 3);
  dispose?.();
}

finish();