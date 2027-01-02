// Single-job cancellation, race safety, route auth/ownership, and leave-guard logic.
// Uses fakes for media and browser history/location; real SQLite library, real
// job queue, real uploads, and real Express panel auth.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  allowGuardedHashChange,
  createLeaveGuard,
  isGuardState,
  runWithLeaveGuard,
} from "../frontend/src/utils/leaveGuard.ts";
import {
  equal,
  finish,
  httpClient,
  listen,
  ok,
  ROOT,
  require,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-stk-cancel-guard");
require("./src/config/settings.cjs").set("bind_address", "127.0.0.1");

const { app, server, io, dashboardJson, requireLoginApi, noStore, installFinalHandlers } =
  require("./app.cjs");
const stickerApi = await import("../src/routes/stickers.api.esm.js");
const { StickerError } = require("./src/stickers/errors.cjs");
const { createQueue } = require("./src/stickers/jobs.cjs");
const studioFactory = require("./src/stickers/studio.cjs");
const library = require("./src/stickers/library.cjs");
const uploads = require("./src/stickers/uploads.cjs");
const owner = require("./src/stickers/owner.cjs");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeWebp(width, height, payload) {
  const body = Buffer.from(payload);
  const buf = Buffer.alloc(20 + body.length);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write("WEBP", 8);
  buf.writeUInt16LE(width, 12);
  buf.writeUInt16LE(height, 14);
  buf[16] = 0;
  body.copy(buf, 20);
  return buf;
}

function makeJpeg(tag = 0) {
  return Buffer.from([0xff, 0xd8, 0xff, tag & 0xff, 0xd9]);
}

function createControllableMedia() {
  let seq = 0;
  const media = {
    gate: null,
    ignoreAbort: false,
    fixedPayload: null,
    startedCount: 0,
    sniff(buffer) {
      if (
        buffer.length >= 12 &&
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
      ) {
        return { kind: "webp", mime: "image/webp", ext: "webp" };
      }
      if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return { kind: "image", mime: "image/jpeg", ext: "jpg" };
      }
      return null;
    },
    async inspect(filePath, sniffed) {
      if (sniffed.kind === "webp") {
        const info = media.describeWebp(readFileSync(filePath));
        return { kind: "webp", mime: sniffed.mime, frames: info.frames, ...info };
      }
      return {
        kind: "image",
        mime: sniffed.mime,
        width: 64,
        height: 64,
        durationMs: 0,
        animated: false,
        frames: null,
      };
    },
    describeWebp(buffer) {
      if (!buffer || buffer.length < 20 || buffer.toString("ascii", 0, 4) !== "RIFF") {
        throw new StickerError("CORRUPT");
      }
      return {
        width: buffer.readUInt16LE(12),
        height: buffer.readUInt16LE(14),
        animated: false,
        durationMs: 0,
        frames: 1,
      };
    },
    async createSticker(input) {
      media.startedCount += 1;
      input.onProgress?.("encoding", 0.5);
      const gate = media.gate;
      if (gate) {
        await new Promise((resolve, reject) => {
          const onAbort = () => {
            if (!media.ignoreAbort) reject(new StickerError("CANCELLED"));
          };
          if (input.signal?.aborted && !media.ignoreAbort) {
            reject(new StickerError("CANCELLED"));
            return;
          }
          input.signal?.addEventListener("abort", onAbort, { once: true });
          gate.promise.then(() => {
            input.signal?.removeEventListener("abort", onAbort);
            resolve();
          }, reject);
        });
      }
      const label = media.fixedPayload ?? `out-${++seq}`;
      return {
        buffer: makeWebp(512, 512, label),
        width: 512,
        height: 512,
        animated: false,
        durationMs: 0,
        sourceMime: input.sniffed.mime,
        qualityReduced: false,
      };
    },
    async makeThumbnail() {
      return makeWebp(16, 16, "thumb");
    },
    async capabilities() {
      return { webp: true, animated: true, gif: true, mp4: true, backgroundRemoval: ["plain"] };
    },
  };
  return media;
}

async function bodyOf(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function waitUntil(pred, tries = 50) {
  for (let i = 0; i < tries; i++) {
    if (pred()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

const media = createControllableMedia();
const queue = createQueue({ concurrency: 1, maxQueued: 10, timeoutGraceMs: 200 });
const studio = studioFactory.createStudio({ media, jobs: queue });
stickerApi.setMedia(media);
stickerApi.setStudio(studio);

app.use(
  "/dashboard/api",
  requireLoginApi,
  noStore,
  stickerApi.jsonUnlessStickerUpload(dashboardJson),
  stickerApi.default,
);
installFinalHandlers();

const { base } = await listen(server);
const http = httpClient(base);
const anon = httpClient(base);

async function uploadBytes(bytes, filename = "clip.jpg") {
  const res = await http.call("/dashboard/api/stickers/uploads", {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-filename": encodeURIComponent(filename),
    },
    body: bytes,
  });
  equal("upload created", res.status, 201);
  return bodyOf(res);
}

try {
  section("queue single-job cancel handles queued, running, done, and unknown");
  {
    const q = createQueue({ concurrency: 1, maxQueued: 4, maxSenderJobs: 2, timeoutGraceMs: 200 });
    const blocker = deferred();
    let abortedRunning = false;
    let ranQueued = false;
    let ranThird = false;

    const first = q.submit(
      async ({ signal }) => {
        await new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            abortedRunning = true;
            resolve();
          });
          blocker.promise.then(resolve);
        });
        return "first";
      },
      { kind: "create", owner: { owner: false } },
    );
    const second = q.submit(
      async () => {
        ranQueued = true;
        return "second";
      },
      { kind: "create", owner: { owner: false } },
    );
    const third = q.submit(
      async () => {
        ranThird = true;
        return "third";
      },
      { kind: "create", owner: { owner: true } },
    );

    const firstErr = first.promise.catch((e) => e);
    const secondErr = second.promise.catch((e) => e);

    // Cancel queued job only; running job keeps running, sender quota frees.
    equal("cancel queued job returns true", q.cancel(second.id), true);
    equal("queued job marked failed", q.get(second.id)?.state, "failed");
    equal("queued job error is CANCELLED", q.get(second.id)?.error?.code, "CANCELLED");
    equal("queued job promise rejected with CANCELLED", (await secondErr)?.code, "CANCELLED");
    equal("cancel queued job twice returns false", q.cancel(second.id), false);
    equal("running job still running", q.get(first.id)?.state, "running");

    // Cancel running job; next queued job drains and succeeds.
    equal("cancel running job returns true", q.cancel(first.id), true);
    equal("running job marked failed", q.get(first.id)?.state, "failed");
    equal("running job signal aborted", abortedRunning, true);
    equal("running job promise rejected with CANCELLED", (await firstErr)?.code, "CANCELLED");
    equal("queued job never ran", ranQueued, false);
    equal("third job drained and resolved", await third.promise, "third");
    equal("third job ran", ranThird, true);
    equal("cancel finished job returns false", q.cancel(third.id), false);
    equal("cancel unknown job returns false", q.cancel("missing-id"), false);
  }

  section("DELETE /stickers/jobs/:id enforces session auth and ownership");
  {
    const unauth = await anon.call("/dashboard/api/stickers/jobs/some-job", { method: "DELETE" });
    equal("unauthenticated DELETE job gets 401", unauth.status, 401);
    await bodyOf(unauth);

    const setupRes = await http.form("/setup", {
      password: "a-good-password",
      confirm: "a-good-password",
    });
    equal("setup signs operator in", setupRes.status, 303);
    await bodyOf(setupRes);

    const badId = await http.call("/dashboard/api/stickers/jobs/bad..id!", { method: "DELETE" });
    equal("malformed job id gets 404", badId.status, 404);
    equal("malformed job id code", (await bodyOf(badId))?.code, "NOT_FOUND");

    const missing = await http.call("/dashboard/api/stickers/jobs/unknown-job", {
      method: "DELETE",
    });
    equal("unknown job id gets 404", missing.status, 404);
    equal("unknown job id code", (await bodyOf(missing))?.code, "NOT_FOUND");

    // A job belonging to a different owner is invisible and untouched.
    const otherOwner = { key: "other-user-owner", kind: "user" };
    media.fixedPayload = "other-owner-sticker";
    const otherJob = studio.createFromBuffer({
      owner: otherOwner,
      buffer: makeJpeg(1),
      source: "BOT_COMMAND",
      name: "Other",
    });
    await otherJob.promise;
    media.fixedPayload = null;

    const foreignDel = await http.call(`/dashboard/api/stickers/jobs/${otherJob.jobId}`, {
      method: "DELETE",
    });
    equal("cancelling another owner's job returns 404", foreignDel.status, 404);
    await bodyOf(foreignDel);
    equal("other owner's sticker survives", library.listStickers(otherOwner).total, 1);
  }

  section("cancel queued, running, and stubborn-running jobs via DELETE route");
  {
    const panelWho = owner.forPanel();
    const beforeCount = library.listStickers(panelWho).total;

    // Hold concurrency slot 1 with running job A, queue job B behind it.
    const gate = deferred();
    media.gate = gate;
    const upA = await uploadBytes(makeJpeg(2), "a.jpg");
    const upB = await uploadBytes(makeJpeg(3), "b.jpg");
    const upAPath = uploads.get(panelWho, upA.uploadId).path;
    const upBPath = uploads.get(panelWho, upB.uploadId).path;

    const resA = await http.json("/dashboard/api/stickers/jobs", { uploadId: upA.uploadId });
    const { jobId: jobA } = await bodyOf(resA);
    equal("job A accepted", resA.status, 202);
    ok("job A started running", await waitUntil(() => queue.get(jobA)?.state === "running"));

    const resB = await http.json("/dashboard/api/stickers/jobs", { uploadId: upB.uploadId });
    const { jobId: jobB } = await bodyOf(resB);
    equal("job B accepted", resB.status, 202);
    equal("job B is queued", queue.get(jobB)?.state, "queued");

    // Cancel queued job B.
    const delB = await http.call(`/dashboard/api/stickers/jobs/${jobB}`, { method: "DELETE" });
    const bodyB = await bodyOf(delB);
    equal("DELETE queued job returns 200", delB.status, 200);
    equal("queued job cancelled flag", bodyB.cancelled, true);
    equal("queued job deletedSticker false", bodyB.deletedSticker, false);
    equal("queued job discardedUpload true", bodyB.discardedUpload, true);
    equal("job B upload record removed", uploads.get(panelWho, upB.uploadId), null);
    equal("job B upload file removed", existsSync(upBPath), false);

    // Cancel running job A while converter ignores abort, then release gate.
    media.ignoreAbort = true;
    const delA = await http.call(`/dashboard/api/stickers/jobs/${jobA}`, { method: "DELETE" });
    const bodyA = await bodyOf(delA);
    equal("DELETE running job returns 200", delA.status, 200);
    equal("running job cancelled flag", bodyA.cancelled, true);
    equal("running job discardedUpload true", bodyA.discardedUpload, true);
    equal("job A upload record removed", uploads.get(panelWho, upA.uploadId), null);
    equal("job A upload file removed", existsSync(upAPath), false);

    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 40));
    media.gate = null;
    media.ignoreAbort = false;

    equal(
      "stubborn aborted job never saved a sticker",
      library.listStickers(panelWho).total,
      beforeCount,
    );
    const pollA = await http.call(`/dashboard/api/stickers/jobs/${jobA}`);
    const pollABody = await bodyOf(pollA);
    equal("GET cancelled job reports failed", pollABody.state, "failed");
    equal("GET cancelled job code is CANCELLED", pollABody.error?.code, "CANCELLED");
  }

  section("cancel just-finished job deletes only newly created sticker, never pre-existing");
  {
    const panelWho = owner.forPanel();
    const pack = library.createPack(panelWho, "Cancel Pack");

    // 1. Newly created sticker (also added to pack): DELETE removes it and its pack entry.
    media.fixedPayload = "brand-new-sticker";
    const upNew = await uploadBytes(makeJpeg(4), "new.jpg");
    const upNewPath = uploads.get(panelWho, upNew.uploadId).path;
    const postNew = await http.json("/dashboard/api/stickers/jobs", {
      uploadId: upNew.uploadId,
      name: "Brand New",
      packId: pack.id,
    });
    const { jobId: newJobId } = await bodyOf(postNew);
    ok("new job finished", await waitUntil(() => queue.get(newJobId)?.state === "done"));
    const createdId = queue.get(newJobId).result.sticker.id;
    equal(
      "new sticker exists before cancel",
      library.getSticker(panelWho, createdId).id,
      createdId,
    );
    equal(
      "pack holds the new sticker before cancel",
      library.getPack(panelWho, pack.id).items.length,
      1,
    );

    const delNew = await http.call(`/dashboard/api/stickers/jobs/${newJobId}`, {
      method: "DELETE",
    });
    const delNewBody = await bodyOf(delNew);
    equal("DELETE just-finished new job returns 200", delNew.status, 200);
    equal("new sticker was deleted", delNewBody.deletedSticker, true);
    equal("unused upload was discarded", delNewBody.discardedUpload, true);
    equal("upload file removed", existsSync(upNewPath), false);
    equal("pack is empty again", library.getPack(panelWho, pack.id).items.length, 0);
    let gone = false;
    try {
      library.getSticker(panelWho, createdId);
    } catch (error) {
      gone = error?.code === "NOT_FOUND";
    }
    ok("new sticker row is gone", gone);

    // Polling after cancel must not return the deleted sticker.
    const afterPoll = await bodyOf(await http.call(`/dashboard/api/stickers/jobs/${newJobId}`));
    equal("polled job after cancel is failed", afterPoll.state, "failed");
    equal("polled job after cancel has no sticker", afterPoll.sticker, null);

    // Idempotent second DELETE.
    const delAgain = await bodyOf(
      await http.call(`/dashboard/api/stickers/jobs/${newJobId}`, { method: "DELETE" }),
    );
    equal("second DELETE is idempotent", delAgain.deletedSticker, false);

    // 2. Pre-existing sticker: job dedupes (created === false) -> DELETE must NEVER delete it!
    media.fixedPayload = "pre-existing-sticker";
    const upPre1 = await uploadBytes(makeJpeg(5), "pre1.jpg");
    const postPre1 = await http.json("/dashboard/api/stickers/jobs", {
      uploadId: upPre1.uploadId,
      name: "Already There",
    });
    const { jobId: preJob1 } = await bodyOf(postPre1);
    ok("seed job finished", await waitUntil(() => queue.get(preJob1)?.state === "done"));
    const existingId = queue.get(preJob1).result.sticker.id;

    const upPre2 = await uploadBytes(makeJpeg(6), "pre2.jpg");
    const postPre2 = await http.json("/dashboard/api/stickers/jobs", {
      uploadId: upPre2.uploadId,
      name: "Duplicate",
      packId: pack.id,
    });
    const { jobId: preJob2 } = await bodyOf(postPre2);
    ok("duplicate job finished", await waitUntil(() => queue.get(preJob2)?.state === "done"));
    equal("duplicate job reports created false", queue.get(preJob2).result.created, false);
    equal(
      "duplicate job added existing sticker to pack",
      library.getPack(panelWho, pack.id).items.length,
      1,
    );

    const delPre = await http.call(`/dashboard/api/stickers/jobs/${preJob2}`, {
      method: "DELETE",
    });
    const delPreBody = await bodyOf(delPre);
    equal("DELETE duplicate finished job returns 200", delPre.status, 200);
    equal("pre-existing sticker was NOT deleted", delPreBody.deletedSticker, false);
    equal("duplicate upload was discarded", delPreBody.discardedUpload, true);
    equal(
      "pre-existing sticker still exists",
      library.getSticker(panelWho, existingId).id,
      existingId,
    );
    equal(
      "pack addition from cancelled duplicate job was undone",
      library.getPack(panelWho, pack.id).items.length,
      0,
    );
    media.fixedPayload = null;
  }

  section("shared upload stays alive while another job holds it");
  {
    const panelWho = owner.forPanel();
    const gate = deferred();
    media.gate = gate;
    const shared = await uploadBytes(makeJpeg(7), "shared.jpg");
    const sharedPath = uploads.get(panelWho, shared.uploadId).path;

    const post1 = await http.json("/dashboard/api/stickers/jobs", { uploadId: shared.uploadId });
    const { jobId: j1 } = await bodyOf(post1);
    ok("first shared job running", await waitUntil(() => queue.get(j1)?.state === "running"));

    const post2 = await http.json("/dashboard/api/stickers/jobs", { uploadId: shared.uploadId });
    const { jobId: j2 } = await bodyOf(post2);
    equal("second shared job queued", queue.get(j2)?.state, "queued");

    const del2 = await bodyOf(
      await http.call(`/dashboard/api/stickers/jobs/${j2}`, { method: "DELETE" }),
    );
    equal("cancelling second job keeps upload while first holds it", del2.discardedUpload, false);
    ok("shared upload still present", Boolean(uploads.get(panelWho, shared.uploadId)));
    ok("shared upload file still on disk", existsSync(sharedPath));

    const del1 = await bodyOf(
      await http.call(`/dashboard/api/stickers/jobs/${j1}`, { method: "DELETE" }),
    );
    equal("cancelling last holding job discards upload", del1.discardedUpload, true);
    equal("shared upload removed", uploads.get(panelWho, shared.uploadId), null);
    equal("shared upload file removed", existsSync(sharedPath), false);

    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));
    media.gate = null;
  }

  section("stale account epoch refuses delete and leaves restored library intact");
  {
    const panelWho = owner.forPanel();
    media.fixedPayload = "epoch-sticker";
    const up = await uploadBytes(makeJpeg(8), "epoch.jpg");
    const post = await http.json("/dashboard/api/stickers/jobs", {
      uploadId: up.uploadId,
      name: "Epoch Sticker",
    });
    const { jobId } = await bodyOf(post);
    ok("epoch job finished", await waitUntil(() => queue.get(jobId)?.state === "done"));
    const stickerId = queue.get(jobId).result.sticker.id;
    const oldEpoch = library.epoch();

    // Simulate account reset / backup activation advancing the epoch.
    library.resetForActivation();

    let epochRefusedDelete = false;
    try {
      library.deleteStickers(panelWho, [stickerId], { confirm: true, epoch: oldEpoch });
    } catch (error) {
      epochRefusedDelete = error?.code === "CANCELLED";
    }
    ok("library.deleteStickers refuses stale epoch", epochRefusedDelete);

    const staleDel = await http.call(`/dashboard/api/stickers/jobs/${jobId}`, {
      method: "DELETE",
    });
    equal("DELETE stale-epoch job returns 404", staleDel.status, 404);
    await bodyOf(staleDel);
    equal(
      "sticker survives stale-epoch cancel",
      library.getSticker(panelWho, stickerId).id,
      stickerId,
    );
    media.fixedPayload = null;
  }

  section("leave guard handles back, nav, hash, links, reload, and Android home");
  {
    function createFakeEnv(
      initialEntries = [{ url: "http://localhost/#stickers/create", state: null }],
    ) {
      const stack = initialEntries.map((entry) => ({ ...entry }));
      let index = stack.length - 1;
      const calls = {
        back: 0,
        leaveBack: [],
        setHash: [],
        navigateHref: [],
      };
      const hashOf = (url) => {
        const i = url.indexOf("#");
        return i >= 0 ? url.slice(i) : "";
      };
      const env = {
        stack,
        calls,
        getIndex: () => index,
        getHref: () => stack[index].url,
        getHash: () => hashOf(stack[index].url),
        getHistoryState: () => stack[index].state,
        getHistoryLength: () => stack.length,
        pushState(state, url) {
          stack.splice(index + 1);
          stack.push({ url, state });
          index = stack.length - 1;
        },
        replaceState(state, url) {
          stack[index] = { url, state };
        },
        historyBack() {
          calls.back += 1;
          if (index > 0) index -= 1;
        },
        leaveBack(hadPriorHistory) {
          calls.leaveBack.push(hadPriorHistory);
          if (index > 0) index -= 1;
          if (hadPriorHistory && index > 0) index -= 1;
        },
        setHash(hash) {
          calls.setHash.push(hash);
          const baseUrl = stack[index].url.split("#")[0];
          stack.splice(index + 1);
          stack.push({ url: `${baseUrl}${hash}`, state: null });
          index = stack.length - 1;
        },
        navigateHref(href, target) {
          calls.navigateHref.push({ href, target });
        },
        simulateBack(guard) {
          if (index > 0) index -= 1;
          guard.handlePopState();
        },
        simulateUserHashEdit(guard, nextHash) {
          const baseUrl = stack[index].url.split("#")[0];
          stack.splice(index + 1);
          stack.push({ url: `${baseUrl}${nextHash}`, state: null });
          index = stack.length - 1;
          return guard.handleHashChange();
        },
      };
      return env;
    }

    // 1. Direct Media Hub entry (history length 1): sentinel gives Android WebView canGoBack() === true.
    {
      const env = createFakeEnv([{ url: "http://localhost/#stickers/create", state: null }]);
      let promptOpen = false;
      let confirmed = 0;
      let unloaded = 0;
      const guard = createLeaveGuard(env, {
        onPromptChange: (open) => {
          promptOpen = open;
        },
        onConfirmLeave: async () => {
          confirmed += 1;
        },
        onUnloadLeave: () => {
          unloaded += 1;
        },
      });

      guard.activate();
      equal("sentinel pushed so WebView canGoBack", env.getHistoryLength(), 2);
      ok("top history state has guard marker", isGuardState(env.getHistoryState(), guard.id));

      // Android back pops sentinel -> re-pushes sentinel & opens dialog.
      env.simulateBack(guard);
      equal("back opens confirmation dialog", promptOpen, true);
      equal("sentinel re-pushed so second back still hits dialog", env.getHistoryLength(), 2);
      equal("back alone does not cancel", confirmed, 0);

      // Stay keeps it running.
      guard.stay();
      equal("Stay closes dialog", promptOpen, false);
      equal("Stay keeps guard active", guard.isActive(), true);
      equal("Stay does not cancel", confirmed, 0);

      // Leaving app to Android home screen (visibility hidden + pagehide without beforeunload) deletes NOTHING.
      guard.handleVisibilityChange("hidden");
      guard.handlePageHide(false);
      guard.handlePageHide(true);
      guard.handleVisibilityChange("visible");
      equal("Android home deletes nothing (confirm)", confirmed, 0);
      equal("Android home deletes nothing (unload)", unloaded, 0);
      equal("guard remains active after returning from home", guard.isActive(), true);

      // Back -> Leave cancels and pops sentinel (hadPriorHistory = false).
      env.simulateBack(guard);
      equal("second back re-opens dialog", promptOpen, true);
      await guard.confirmLeave();
      equal("confirmLeave runs cancel callback", confirmed, 1);
      equal("confirmLeave closes dialog", promptOpen, false);
      equal("confirmLeave disarms guard", guard.isActive(), false);
      equal("direct entry leaveBack receives hadPriorHistory false", env.calls.leaveBack[0], false);
    }

    // 2. Prior history exists: back -> Leave navigates back past sentinel to prior screen.
    {
      const env = createFakeEnv([
        { url: "http://localhost/#stickers/library", state: null },
        { url: "http://localhost/#stickers/create", state: null },
      ]);
      let confirmed = 0;
      const guard = createLeaveGuard(env, {
        onPromptChange: () => {},
        onConfirmLeave: () => {
          confirmed += 1;
        },
      });
      guard.activate();
      equal("prior history length + sentinel is 3", env.getHistoryLength(), 3);
      env.simulateBack(guard);
      await guard.confirmLeave();
      equal("confirmed cancel ran", confirmed, 1);
      equal("prior history leaveBack receives true", env.calls.leaveBack[0], true);
      equal("landed back on library", env.getHash(), "#stickers/library");
    }

    // 3. Panel navigation callback, hash change, and link click interception.
    {
      const env = createFakeEnv([{ url: "http://localhost/#stickers/create", state: null }]);
      let promptOpen = false;
      let confirmed = 0;
      let navRan = 0;
      const guard = createLeaveGuard(env, {
        onPromptChange: (open) => {
          promptOpen = open;
        },
        onConfirmLeave: () => {
          confirmed += 1;
        },
      });
      guard.activate();

      // Navigation link via runWithLeaveGuard
      const allowedNav = runWithLeaveGuard(() => {
        navRan += 1;
      });
      equal("navigation blocked while active", allowedNav, false);
      equal("navigation callback held", navRan, 0);
      equal("dialog opened on navigation", promptOpen, true);
      guard.stay();
      equal("Stay drops pending navigation", navRan, 0);

      // Hash change via URL bar
      const allowedHash = env.simulateUserHashEdit(guard, "#overview");
      equal("hashchange blocked while active", allowedHash, false);
      equal("allowGuardedHashChange helper matches restored hash", allowGuardedHashChange(), true);
      equal("hash restored to guarded create view", env.getHash(), "#stickers/create");
      equal("dialog opened on hash change", promptOpen, true);
      await guard.confirmLeave();
      equal("Leave ran cancel before hash change", confirmed, 1);
      equal("Leave applied target hash", env.calls.setHash[0], "#overview");
    }

    // 4. Link click interception (ignores _blank, intercepts same-tab).
    {
      const env = createFakeEnv([{ url: "http://localhost/#stickers/create", state: null }]);
      let confirmed = 0;
      const guard = createLeaveGuard(env, {
        onPromptChange: () => {},
        onConfirmLeave: () => {
          confirmed += 1;
        },
      });
      guard.activate();
      equal(
        "_blank link is not blocked",
        guard.handleLinkClick("https://example.com", "_blank"),
        false,
      );
      equal(
        "same-tab link is blocked",
        guard.handleLinkClick("http://localhost/#logs", null),
        true,
      );
      await guard.confirmLeave();
      equal("Leave cancelled before following link", confirmed, 1);
      equal("Leave followed link", env.calls.navigateHref[0]?.href, "http://localhost/#logs");
    }

    // 5. Reload (beforeunload -> pagehide) cancels; beforeunload -> Stay does not.
    {
      const env = createFakeEnv([{ url: "http://localhost/#stickers/create", state: null }]);
      let unloaded = 0;
      const guard = createLeaveGuard(env, {
        onPromptChange: () => {},
        onConfirmLeave: () => {},
        onUnloadLeave: () => {
          unloaded += 1;
        },
      });
      guard.activate();
      equal("beforeunload prompts while active", guard.handleBeforeUnload(), true);
      // User clicked Stay and returned -> resets sawBeforeUnload.
      guard.handleVisibilityChange("visible");
      guard.handlePageHide(false);
      equal("staying after beforeunload does not cancel", unloaded, 0);

      // User reloads and confirms in browser prompt -> pagehide(false) cancels once.
      equal("beforeunload prompts again", guard.handleBeforeUnload(), true);
      guard.handlePageHide(false);
      equal("confirmed reload triggers unload cancel", unloaded, 1);
      guard.handlePageHide(false);
      equal("unload cancel runs once", unloaded, 1);
    }

    // 6. Normal job completion / failure removes overlay & guard and pops sentinel cleanly.
    {
      const env = createFakeEnv([{ url: "http://localhost/#stickers/create", state: null }]);
      let promptOpen = false;
      let confirmed = 0;
      const guard = createLeaveGuard(env, {
        onPromptChange: (open) => {
          promptOpen = open;
        },
        onConfirmLeave: () => {
          confirmed += 1;
        },
      });
      guard.activate();
      env.simulateBack(guard);
      equal("dialog open before job finishes", promptOpen, true);
      guard.deactivate();
      equal("deactivate closes dialog", promptOpen, false);
      equal("deactivate never runs cancel", confirmed, 0);
      equal("deactivate pops sentinel back to original entry", env.calls.back, 1);
      // Simulate the browser's async popstate from that cleanup back().
      guard.handlePopState();
      equal("cleanup popstate does not reopen dialog", promptOpen, false);
    }
  }

  section("reusable overlay and CreateView wiring contract");
  {
    const overlaySrc = readFileSync(
      join(ROOT, "frontend/src/components/ui/loading-overlay.tsx"),
      "utf8",
    );
    const createSrc = readFileSync(
      join(ROOT, "frontend/src/views/stickers/CreateView.tsx"),
      "utf8",
    );
    const jobHookSrc = readFileSync(
      join(ROOT, "frontend/src/views/stickers/useStickerJob.ts"),
      "utf8",
    );
    ok(
      "LoadingOverlay uses LevixMark loading state",
      overlaySrc.includes('<LevixMark state="loading"'),
    );
    ok("LoadingOverlay stacks above header/sidebar/nav", overlaySrc.includes("z-[60]"));
    ok("LoadingOverlay traps focus", overlaySrc.includes("useFocusTrap("));
    ok("LoadingOverlay scrolls to top on open", overlaySrc.includes("window.scrollTo(0, 0)"));
    ok(
      "LoadingOverlay respects reduced motion",
      overlaySrc.includes("motion-reduce:transition-none"),
    );
    ok("CreateView uses reusable LoadingOverlay", createSrc.includes("<LoadingOverlay"));
    ok("CreateView uses reusable useLeaveGuard", createSrc.includes("useLeaveGuard("));
    ok(
      "CreateView stacks ConfirmDialog above LoadingOverlay",
      createSrc.includes('overlayClassName="z-[65]"'),
    );
    ok(
      "useStickerJob cancels in-flight submit race",
      jobHookSrc.includes("cancelledTicket.current === mine"),
    );
  }
} finally {
  io.close();
  server.close();
}

finish();
