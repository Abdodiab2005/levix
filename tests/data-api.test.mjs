// Authenticated data routes (todos, debts, notes, warnings) against real
// Express app.cjs session/origin middleware and isolated SQLite. No WhatsApp
// socket or external network is touched.

import {
  equal,
  finish,
  httpClient,
  listen,
  ok,
  require,
  section,
  useTempDataDir,
} from "./harness.mjs";

useTempDataDir("levix-data-api");

const store = require("./src/db/store.cjs");
const todoCmd = require("./src/commands/todo.cjs");
const debtCmd = require("./src/commands/debt.cjs");
const saveCmd = require("./src/commands/group/save.cjs");
const { groupMetadataCache } = await import("../src/core/socket.js");
const { default: dataRoutes } = await import("../src/routes/data.api.esm.js");
const { cleanPeerLabel, computeUnsettledTotals, flattenTodos, formatMoney, normalizeKeywordDraft } =
  await import("../frontend/src/views/records/dataHelpers.ts");

require("./src/config/settings.cjs").set("bind_address", "127.0.0.1");
const {
  app,
  server,
  io,
  dashboardJson,
  requireLoginApi,
  noStore,
  installFinalHandlers,
} = require("./app.cjs");

app.use("/dashboard/api", requireLoginApi, noStore, dashboardJson, dataRoutes);
installFinalHandlers();

const { base } = await listen(server);
const anon = httpClient(base);
const http = httpClient(base);

const alice = "201111111111@s.whatsapp.net";
const bob = "201222222222@s.whatsapp.net";
const selfPhone = "201999999999@s.whatsapp.net";
const lidWithName = "555000111@lid";
const lidNoName = "555000222@lid";
const lidLateMapped = "555000333@lid";
const hiddenPhone = "201333333333@s.whatsapp.net";
const hiddenPhoneLate = "201333333344@s.whatsapp.net";
const groupA = "120363000111222@g.us";
const groupB = "120363000333444@g.us";

async function jsonReq(path, body, method = "POST") {
  const res = await http.json(`/dashboard/api${path}`, body, method);
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function getReq(path) {
  const res = await http.call(`/dashboard/api${path}`);
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function delReq(path, body) {
  const res = body
    ? await http.json(`/dashboard/api${path}`, body, "DELETE")
    : await http.call(`/dashboard/api${path}`, { method: "DELETE" });
  return { status: res.status, body: await res.json().catch(() => null) };
}

try {
  section("shared limits come from one store definition");
  equal("todo MAX_TASKS matches store", todoCmd.MAX_TASKS, store.MAX_TASKS);
  equal("todo MAX_TASK_CHARS matches store", todoCmd.MAX_TASK_CHARS, store.MAX_TASK_CHARS);
  equal(
    "debt MAX_DEBTS_PER_CHAT matches store",
    debtCmd.MAX_DEBTS_PER_CHAT,
    store.MAX_DEBTS_PER_CHAT,
  );
  equal(
    "debt MAX_DESCRIPTION_CHARS matches store",
    debtCmd.MAX_DESCRIPTION_CHARS,
    store.MAX_DESCRIPTION_CHARS,
  );
  section("operator session required on every data route");
  const unauthChecks = [
    ["GET", "/todos"],
    ["POST", "/todos", { text: "x", accountEpoch: 0 }],
    ["PATCH", `/todos/${encodeURIComponent(alice)}/0`, { text: "y", accountEpoch: 0 }],
    ["DELETE", `/todos/${encodeURIComponent(alice)}/0?accountEpoch=0`],
    ["GET", "/debts"],
    ["POST", "/debts", { debtorId: alice, creditorId: bob, amount: 5, accountEpoch: 0 }],
    ["PATCH", "/debts/1", { settled: true, accountEpoch: 0 }],
    ["DELETE", "/debts/1?accountEpoch=0"],
    ["GET", "/notes"],
    ["POST", "/notes", { groupId: groupA, keyword: "k", text: "v", accountEpoch: 0 }],
    ["PATCH", `/notes/${encodeURIComponent(groupA)}/k`, { text: "v2", accountEpoch: 0 }],
    ["DELETE", `/notes/${encodeURIComponent(groupA)}/k?accountEpoch=0`],
    ["GET", "/warnings"],
    [
      "DELETE",
      `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(alice)}/0?accountEpoch=0`,
    ],
    [
      "DELETE",
      `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(alice)}?accountEpoch=0`,
    ],
  ];
  for (const [method, path, payload] of unauthChecks) {
    const res = await anon.call(`/dashboard/api${path}`, {
      method,
      ...(payload
        ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
        : {}),
    });
    equal(`${method} ${path} requires session`, res.status, 401);
  }

  // Sign in via real setup flow
  const setup = await http.form(
    "/setup",
    { password: "a-good-password", confirm: "a-good-password" },
    { origin: base },
  );
  equal("setup signs operator in", setup.status, 303);

  // Foreign origin rejected on writes
  for (const [method, path] of [
    ["POST", "/todos"],
    ["POST", "/debts"],
    ["POST", "/notes"],
    [
      "DELETE",
      `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(alice)}?accountEpoch=0`,
    ],
  ]) {
    const res = await http.call(`/dashboard/api${path}`, {
      method,
      headers: { origin: "https://foreign.example.invalid", "content-type": "application/json" },
      body: JSON.stringify({ accountEpoch: 0 }),
    });
    equal(`${method} ${path} blocks foreign origin`, res.status, 403);
  }

  // Seed identities and a paired self identity (no socket touched)
  store.authWrite(
    "creds",
    JSON.stringify({ registered: true, me: { id: selfPhone, name: "Owner" } }),
  );
  store.saveUserMetadata({ jid: alice, savedName: "Alice" });
  store.saveUserMetadata({ jid: bob, displayName: "Bob Push" });
  store.saveUserMetadata({ jid: lidWithName, savedName: "Named LID" });
  store.storeLidPnMapping(lidNoName, hiddenPhone);
  store.upsertGroupDirectory(groupA, { subject: "Family Group", participantCount: 6 });
  groupMetadataCache.set(groupB, { subject: "Live Work Group", participants: [] });

  section("todos: happy path, identity privacy, validation, limits, replaced account");
  let epoch = (await getReq("/todos")).body.accountEpoch;
  equal("initial todos epoch is 0", epoch, 0);

  let r = await jsonReq("/todos", { text: "Buy milk", accountEpoch: epoch });
  equal("POST /todos defaults to linked self", r.status, 201);
  equal("POST /todos stores under self JID", r.body.user_id, selfPhone);

  r = await jsonReq("/todos", { userId: lidWithName, text: "Call mom", accountEpoch: epoch });
  equal("POST /todos accepts LID user", r.status, 201);
  equal("named LID resolves ownerName", r.body.ownerName, "Named LID");

  r = await jsonReq("/todos", { userId: lidNoName, text: "Secret LID task", accountEpoch: epoch });
  equal("POST /todos accepts nameless LID user", r.status, 201);
  equal("nameless LID does not leak mapped phone", r.body.ownerName, null);
  ok("response has no extra phone/lid keys", !("phone" in r.body) && !("lid" in r.body));

  r = await getReq("/todos");
  equal("GET /todos succeeds", r.status, 200);
  const lidRow = r.body.todos.find((row) => row.user_id === lidNoName);
  equal("GET /todos never leaks LID mapped phone", lidRow?.ownerName, null);
  ok("GET /todos JSON omits hidden phone digits", !JSON.stringify(r.body).includes("201333333333"));

  r = await jsonReq(
    `/todos/${encodeURIComponent(selfPhone)}/0`,
    { text: "Buy oat milk", expected: "Buy milk", accountEpoch: epoch },
    "PATCH",
  );
  equal("PATCH /todos updates task", r.status, 200);
  equal("PATCH /todos writes through store", store.getUserTodos(selfPhone)[0], "Buy oat milk");

  r = await delReq(`/todos/${encodeURIComponent(selfPhone)}/0`, {
    expected: "Buy oat milk",
    accountEpoch: epoch,
  });
  equal("DELETE /todos removes task", r.status, 200);
  equal("DELETE /todos updates store", store.getUserTodos(selfPhone).length, 0);

  // Validation
  equal(
    "empty task rejected",
    (await jsonReq("/todos", { text: "   ", accountEpoch: epoch })).status,
    400,
  );
  equal(
    "oversized task rejected",
    (await jsonReq("/todos", { text: "x".repeat(store.MAX_TASK_CHARS + 1), accountEpoch: epoch }))
      .status,
    400,
  );
  equal(
    "invalid todo user rejected",
    (await jsonReq("/todos", { userId: groupA, text: "hi", accountEpoch: epoch })).status,
    400,
  );
  // A command can shift the list between the panel's read and its write.
  const shifted = `/todos/${encodeURIComponent(selfPhone)}/0`;
  for (const [label, extra] of [
    ["stale", { expected: "first" }],
    ["missing", {}],
  ]) {
    store.saveUserTodos(selfPhone, ["second", "third"]);
    r = await jsonReq(shifted, { text: "edited", ...extra, accountEpoch: epoch }, "PATCH");
    equal(`PATCH /todos with ${label} expected returns 409`, r.status, 409);
    equal(`PATCH /todos with ${label} expected code`, r.body.code, "CHANGED");
    r = await delReq(shifted, { ...extra, accountEpoch: epoch });
    equal(`DELETE /todos with ${label} expected returns 409`, r.status, 409);
    equal(`DELETE /todos with ${label} expected code`, r.body.code, "CHANGED");
    equal(
      `${label} expected leaves the list as is`,
      store.getUserTodos(selfPhone).join(),
      "second,third",
    );
  }
  r = await delReq(`/todos/${encodeURIComponent(selfPhone)}/9`, {
    expected: "third",
    accountEpoch: epoch,
  });
  equal("index past the end returns CHANGED", r.body.code, "CHANGED");
  store.saveUserTodos(selfPhone, []);
  equal(
    "non-integer todo index rejected",
    (await delReq(`/todos/${encodeURIComponent(selfPhone)}/abc?accountEpoch=${epoch}`)).status,
    400,
  );
  equal(
    "missing accountEpoch rejected",
    (await jsonReq("/todos", { text: "no epoch" })).status,
    400,
  );

  // Limit enforcement
  store.saveUserTodos(
    alice,
    Array.from({ length: store.MAX_TASKS }, (_, i) => `Task ${i}`),
  );
  r = await jsonReq("/todos", { userId: alice, text: "Overflow", accountEpoch: epoch });
  equal("todo over MAX_TASKS refused", r.status, 400);
  equal("todo limit error code", r.body.code, "LIMIT");
  equal("todo count stays at MAX_TASKS", store.getUserTodos(alice).length, store.MAX_TASKS);

  // Replaced account refusal
  const staleTodoEpoch = epoch;
  store.advanceAccountEpoch();
  epoch = store.accountEpoch();
  r = await jsonReq("/todos", { userId: bob, text: "Stale write", accountEpoch: staleTodoEpoch });
  equal("POST /todos refuses stale accountEpoch", r.status, 409);
  equal("POST /todos stale error code", r.body.code, "ACCOUNT_CHANGED");
  equal("stale POST wrote nothing", store.getUserTodos(bob).length, 0);
  r = await jsonReq(
    `/todos/${encodeURIComponent(alice)}/0`,
    { text: "Stale edit", accountEpoch: staleTodoEpoch },
    "PATCH",
  );
  equal("PATCH /todos refuses stale accountEpoch", r.status, 409);
  r = await delReq(`/todos/${encodeURIComponent(alice)}/0?accountEpoch=${staleTodoEpoch}`);
  equal("DELETE /todos refuses stale accountEpoch", r.status, 409);

  section("debts: happy path, settle/reopen, summary, validation, limits, replaced account");
  r = await jsonReq("/debts", {
    debtorId: alice,
    amount: 120.5,
    currency: "usd",
    description: "Dinner",
    accountEpoch: epoch,
  });
  equal("POST /debts creates debt", r.status, 201);
  equal("POST /debts defaults creditor to self", r.body.debt.creditor_id, selfPhone);
  equal("POST /debts derives private chat key", r.body.debt.group_id, `private-${alice}`);
  equal("POST /debts uppercases currency", r.body.debt.currency, "USD");
  equal("POST /debts resolves debtorName", r.body.debt.debtorName, "Alice");
  const debtId1 = r.body.debt.id;

  const d2 = await jsonReq("/debts", {
    debtorId: bob,
    creditorId: alice,
    amount: 500,
    currency: "EGP",
    description: "Groceries",
    accountEpoch: epoch,
  });
  equal("POST /debts second currency", d2.status, 201);

  const d3 = await jsonReq("/debts", {
    debtorId: lidNoName,
    creditorId: alice,
    amount: 30,
    currency: "USD",
    description: "Coffee",
    accountEpoch: epoch,
  });
  equal("POST /debts nameless LID debtor", d3.status, 201);
  equal("nameless LID debtor does not leak phone", d3.body.debt.debtorName, null);

  const d4 = await jsonReq("/debts", {
    debtorId: bob,
    creditorId: selfPhone,
    amount: 20,
    currency: "USD",
    description: "Tickets",
    accountEpoch: epoch,
  });
  equal("POST /debts fourth debt", d4.status, 201);

  // The linked account owes: the chat is keyed by the creditor.
  const owner = "201555555555@s.whatsapp.net";
  for (const debtorId of ["self", selfPhone]) {
    r = await jsonReq("/debts", { debtorId, creditorId: owner, amount: 1, accountEpoch: epoch });
    equal(`POST /debts debtor ${debtorId === "self" ? "self" : "own number"}`, r.status, 201);
    equal("chat key is the creditor", r.body.debt.group_id, `private-${owner}`);
    store.deleteDebt(r.body.debt.id);
  }
  store.storeLidPnMapping("555000444@lid", owner);
  for (const [label, parties] of [
    ["same contact", { debtorId: alice, creditorId: alice }],
    ["self twice", { debtorId: "self", creditorId: selfPhone }],
    ["default creditor is debtor", { debtorId: selfPhone }],
    ["LID and phone of one person", { debtorId: "555000444@lid", creditorId: owner }],
  ]) {
    r = await jsonReq("/debts", { ...parties, amount: 1, accountEpoch: epoch });
    equal(`POST /debts refuses ${label}`, r.status, 400);
    equal(`${label} code`, r.body.code, "SAME_PARTY");
  }

  r = await getReq("/debts");
  equal("GET /debts succeeds", r.status, 200);
  equal("GET /debts summary has 2 currencies", r.body.summary.unsettledTotals.length, 2);
  const usdTotal = r.body.summary.unsettledTotals.find((x) => x.currency === "USD");
  const egpTotal = r.body.summary.unsettledTotals.find((x) => x.currency === "EGP");
  equal("USD unsettled total sums all 3 USD debts", usdTotal?.total, 170.5);
  equal("EGP unsettled total sums EGP debt", egpTotal?.total, 500);
  equal("summary latestUnsettled capped at 3", r.body.summary.latestUnsettled.length, 3);
  ok("GET /debts never leaks LID mapped phone", !JSON.stringify(r.body).includes("201333333333"));

  // Edit & settle
  r = await jsonReq(
    `/debts/${debtId1}`,
    { amount: 150, description: "Team dinner", settled: true, accountEpoch: epoch },
    "PATCH",
  );
  equal("PATCH /debts updates and settles", r.status, 200);
  equal("debt marked settled", r.body.debt.settled, true);
  ok(
    "settled_at stamped",
    typeof r.body.debt.settled_at === "number" && r.body.debt.settled_at > 0,
  );
  equal("description updated", r.body.debt.description, "Team dinner");

  // Reopen clears settled_at
  r = await jsonReq(`/debts/${debtId1}`, { settled: false, accountEpoch: epoch }, "PATCH");
  equal("PATCH /debts reopens debt", r.status, 200);
  equal("settled_at cleared on reopen", r.body.debt.settled_at, null);

  // New parties move a private debt to the other person's chat.
  const moved = await jsonReq("/debts", { debtorId: alice, amount: 5, accountEpoch: epoch }, "POST");
  const movedPath = `/debts/${moved.body.debt.id}`;
  r = await jsonReq(movedPath, { debtorId: bob, accountEpoch: epoch }, "PATCH");
  equal("PATCH /debts follows the new party", r.body.debt.group_id, `private-${bob}`);
  r = await jsonReq(movedPath, { creditorId: bob, accountEpoch: epoch }, "PATCH");
  equal("PATCH /debts refuses the same person", r.body.code, "SAME_PARTY");
  await jsonReq(`${movedPath}?accountEpoch=${epoch}`, undefined, "DELETE");

  // Validation
  equal(
    "zero amount rejected",
    (await jsonReq("/debts", { debtorId: alice, amount: 0, accountEpoch: epoch })).status,
    400,
  );
  equal(
    "negative amount rejected",
    (await jsonReq("/debts", { debtorId: alice, amount: -5, accountEpoch: epoch })).status,
    400,
  );
  equal(
    "bad currency rejected",
    (
      await jsonReq("/debts", {
        debtorId: alice,
        amount: 10,
        currency: "US D",
        accountEpoch: epoch,
      })
    ).status,
    400,
  );
  equal(
    "oversized description rejected",
    (
      await jsonReq("/debts", {
        debtorId: alice,
        amount: 10,
        description: "d".repeat(store.MAX_DESCRIPTION_CHARS + 1),
        accountEpoch: epoch,
      })
    ).status,
    400,
  );
  equal(
    "empty PATCH rejected",
    (await jsonReq(`/debts/${debtId1}`, { accountEpoch: epoch }, "PATCH")).status,
    400,
  );
  equal(
    "non-boolean settled rejected",
    (await jsonReq(`/debts/${debtId1}`, { settled: "yes", accountEpoch: epoch }, "PATCH")).status,
    400,
  );
  equal(
    "unknown debt PATCH returns 404",
    (await jsonReq("/debts/999999", { settled: true, accountEpoch: epoch }, "PATCH")).status,
    404,
  );
  equal(
    "unknown debt DELETE returns 404",
    (await delReq(`/debts/999999?accountEpoch=${epoch}`)).status,
    404,
  );

  // Limit per chat
  const cappedPeer = "201444444444@s.whatsapp.net";
  const cappedChat = `private-${cappedPeer}`;
  for (let i = 0; i < store.MAX_DEBTS_PER_CHAT; i += 1) {
    store.addDebt({ groupId: cappedChat, debtorId: cappedPeer, creditorId: selfPhone, amount: 1 });
  }
  r = await jsonReq("/debts", { debtorId: cappedPeer, amount: 5, accountEpoch: epoch });
  equal("debt over MAX_DEBTS_PER_CHAT refused", r.status, 400);
  equal("debt limit error code", r.body.code, "LIMIT");

  // Delete debt
  r = await delReq(`/debts/${debtId1}?accountEpoch=${epoch}`);
  equal("DELETE /debts deletes row", r.status, 200);
  equal("deleted debt gone from store", store.getDebt(debtId1), null);

  // Replaced account refusal
  const staleDebtEpoch = epoch;
  store.advanceAccountEpoch();
  epoch = store.accountEpoch();
  equal(
    "POST /debts refuses stale epoch",
    (await jsonReq("/debts", { debtorId: alice, amount: 10, accountEpoch: staleDebtEpoch })).status,
    409,
  );
  equal(
    "PATCH /debts refuses stale epoch",
    (
      await jsonReq(
        `/debts/${d2.body.debt.id}`,
        { settled: true, accountEpoch: staleDebtEpoch },
        "PATCH",
      )
    ).status,
    409,
  );
  equal(
    "DELETE /debts refuses stale epoch",
    (await delReq(`/debts/${d2.body.debt.id}?accountEpoch=${staleDebtEpoch}`)).status,
    409,
  );

  section("notes: happy path, rename, validation, limits, replaced account");
  r = await jsonReq("/notes", {
    groupId: groupA,
    keyword: "#Rules",
    text: "Be respectful",
    accountEpoch: epoch,
  });
  equal("POST /notes creates note", r.status, 201);
  equal("POST /notes strips # and lowercases keyword", r.body.note.keyword, "rules");
  equal("POST /notes resolves groupName", r.body.note.groupName, "Family Group");

  // Duplicate keyword rejected
  r = await jsonReq("/notes", {
    groupId: groupA,
    keyword: "rules",
    text: "Other",
    accountEpoch: epoch,
  });
  equal("duplicate note keyword returns 409", r.status, 409);
  equal("duplicate note code", r.body.code, "NOTE_EXISTS");

  // Second note + rename collision check
  await jsonReq("/notes", {
    groupId: groupA,
    keyword: "wifi",
    text: "guest-pass",
    accountEpoch: epoch,
  });
  r = await jsonReq(
    `/notes/${encodeURIComponent(groupA)}/rules`,
    { keyword: "wifi", text: "conflict", accountEpoch: epoch },
    "PATCH",
  );
  equal("renaming note into existing keyword returns 409", r.status, 409);

  // Atomic rename + text update
  r = await jsonReq(
    `/notes/${encodeURIComponent(groupA)}/rules`,
    { keyword: "guidelines", text: "Be kind and helpful", accountEpoch: epoch },
    "PATCH",
  );
  equal("PATCH /notes renames and updates", r.status, 200);
  equal("old keyword removed", store.getNote(groupA, "rules"), null);
  equal("new keyword saved", store.getNote(groupA, "guidelines"), "Be kind and helpful");

  r = await getReq("/notes");
  equal("GET /notes returns total count", r.body.total, 2);

  // Validation
  equal(
    "non-group note rejected",
    (await jsonReq("/notes", { groupId: alice, keyword: "k", text: "v", accountEpoch: epoch }))
      .status,
    400,
  );
  equal(
    "keyword with spaces rejected",
    (
      await jsonReq("/notes", {
        groupId: groupA,
        keyword: "two words",
        text: "v",
        accountEpoch: epoch,
      })
    ).status,
    400,
  );
  equal(
    "oversized keyword rejected",
    (
      await jsonReq("/notes", {
        groupId: groupA,
        keyword: "k".repeat(store.MAX_NOTE_KEYWORD_CHARS + 1),
        text: "v",
        accountEpoch: epoch,
      })
    ).status,
    400,
  );
  equal(
    "oversized note text rejected",
    (
      await jsonReq("/notes", {
        groupId: groupA,
        keyword: "long",
        text: "t".repeat(store.MAX_NOTE_TEXT_CHARS + 1),
        accountEpoch: epoch,
      })
    ).status,
    400,
  );

  // !save stores the keyword and text whole; no per-group cap applies.
  const longKeyword = `#${"k".repeat(store.MAX_NOTE_KEYWORD_CHARS + 20)}`;
  const longText = "t".repeat(5000);
  const sent = [];
  await saveCmd.execute(
    { sendMessage: async (jid, content) => sent.push([jid, content]) },
    { key: { remoteJid: groupB } },
    [`#${longKeyword}`, longText],
  );
  equal("!save keeps a long keyword and text whole", store.getNote(groupB, longKeyword), longText);
  for (let i = 0; i < 200; i += 1) store.saveNote(groupB, `note${i}`, `body ${i}`);
  r = await jsonReq("/notes", {
    groupId: groupB,
    keyword: "another",
    text: "t".repeat(store.MAX_NOTE_TEXT_CHARS),
    accountEpoch: epoch,
  });
  equal("POST /notes takes 65536 chars past 200 notes", r.status, 201);
  equal("note text limit is 65536", store.MAX_NOTE_TEXT_CHARS, 65536);

  const oldPath = `/notes/${encodeURIComponent(groupB)}/${encodeURIComponent(longKeyword)}`;
  r = await getReq("/notes");
  ok(
    "GET /notes lists the long note",
    r.body.notes.some((n) => n.keyword === longKeyword && n.note_text === longText),
  );
  r = await jsonReq(
    oldPath,
    { keyword: longKeyword, text: `${longText}!`, accountEpoch: epoch },
    "PATCH",
  );
  equal("PATCH /notes edits an existing long keyword", r.status, 200);
  equal("long note updated in place", store.getNote(groupB, longKeyword), `${longText}!`);
  r = await jsonReq(
    oldPath,
    { keyword: "n".repeat(store.MAX_NOTE_KEYWORD_CHARS + 1), text: "x", accountEpoch: epoch },
    "PATCH",
  );
  equal("renaming to a long keyword is refused", r.body.code, "TOO_LONG");
  r = await delReq(`${oldPath}?accountEpoch=${epoch}`);
  equal("DELETE /notes removes a long keyword", r.status, 200);
  equal("long note gone", store.getNote(groupB, longKeyword), null);

  // Delete note
  r = await delReq(`/notes/${encodeURIComponent(groupA)}/guidelines?accountEpoch=${epoch}`);
  equal("DELETE /notes removes note", r.status, 200);
  equal(
    "deleting missing note returns 404",
    (await delReq(`/notes/${encodeURIComponent(groupA)}/guidelines?accountEpoch=${epoch}`)).status,
    404,
  );

  // Replaced account refusal
  const staleNoteEpoch = epoch;
  store.advanceAccountEpoch();
  epoch = store.accountEpoch();
  equal(
    "POST /notes refuses stale epoch",
    (
      await jsonReq("/notes", {
        groupId: groupA,
        keyword: "stale",
        text: "x",
        accountEpoch: staleNoteEpoch,
      })
    ).status,
    409,
  );
  equal(
    "PATCH /notes refuses stale epoch",
    (
      await jsonReq(
        `/notes/${encodeURIComponent(groupA)}/wifi`,
        { text: "x", accountEpoch: staleNoteEpoch },
        "PATCH",
      )
    ).status,
    409,
  );
  equal(
    "DELETE /notes refuses stale epoch",
    (await delReq(`/notes/${encodeURIComponent(groupA)}/wifi?accountEpoch=${staleNoteEpoch}`))
      .status,
    409,
  );

  section("warnings: clear and delete only, identity privacy, validation, replaced account");
  // No add/edit routes exist for warnings
  equal(
    "POST /warnings does not exist",
    (await jsonReq("/warnings", { groupId: groupA, userId: alice, accountEpoch: epoch })).status,
    404,
  );

  store.saveUserWarnings(groupA, alice, [
    { reason: "Posted link", by: bob, date: "2026-01-01T10:00:00.000Z" },
    { reason: "Spam", by: "system", date: "2026-01-02T10:00:00.000Z" },
  ]);
  store.upsertModerationFlag(groupA, alice, { warnCount: 2, lastRule: "spam", reasons: ["Spam"] });
  store.saveUserWarnings(groupB, lidLateMapped, [
    { reason: "Forward", by: lidLateMapped, date: "2026-01-03T10:00:00.000Z" },
  ]);
  // Add a LID->PN mapping after the warning row exists under the LID: GET must not leak the phone.
  store.storeLidPnMapping(lidLateMapped, hiddenPhoneLate);

  r = await getReq("/warnings");
  equal("GET /warnings succeeds", r.status, 200);
  const aliceWarns = r.body.warnings.find(
    (row) => row.group_id === groupA && row.user_id === alice,
  );
  equal("GET /warnings resolves groupName", aliceWarns?.groupName, "Family Group");
  equal("GET /warnings resolves userName", aliceWarns?.userName, "Alice");
  equal("GET /warnings resolves issuer byName", aliceWarns?.warnings[0]?.byName, "Bob Push");
  equal("system issuer has null byName", aliceWarns?.warnings[1]?.byName, null);
  const lidWarns = r.body.warnings.find((row) => row.group_id === groupB);
  equal("GET /warnings resolves live groupName", lidWarns?.groupName, "Live Work Group");
  equal("GET /warnings never leaks LID phone", lidWarns?.userName, null);
  ok("GET /warnings JSON omits hidden phone", !JSON.stringify(r.body).includes("201333333344"));

  const firstWarning = `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(alice)}/0`;
  for (const [label, extra] of [
    ["stale", { expected: "2025-12-31T10:00:00.000Z" }],
    ["missing", {}],
  ]) {
    r = await delReq(firstWarning, { ...extra, accountEpoch: epoch });
    equal(`DELETE warning with ${label} expected returns 409`, r.status, 409);
    equal(`DELETE warning with ${label} expected code`, r.body.code, "CHANGED");
    equal(`${label} expected keeps both warnings`, store.getUserWarnings(groupA, alice).length, 2);
  }

  // Delete one warning
  r = await delReq(firstWarning, { expected: "2026-01-01T10:00:00.000Z", accountEpoch: epoch });
  equal("DELETE single warning succeeds", r.status, 200);
  equal("one warning remains", store.getUserWarnings(groupA, alice).length, 1);
  equal(
    "remaining warning is the second one",
    store.getUserWarnings(groupA, alice)[0].reason,
    "Spam",
  );

  // Deleting last warning clears row and moderation flag
  r = await delReq(firstWarning, { expected: "2026-01-02T10:00:00.000Z", accountEpoch: epoch });
  equal("DELETE last warning succeeds", r.status, 200);
  equal("warnings cleared when empty", store.getUserWarnings(groupA, alice).length, 0);
  equal(
    "moderation flag cleared when last warning deleted",
    store.getModerationFlag(groupA, alice),
    null,
  );

  // Clear all warnings + flag for a member
  store.saveUserWarnings(groupA, bob, [
    { reason: "One", by: "system", date: "2026-01-01T00:00:00.000Z" },
    { reason: "Two", by: "system", date: "2026-01-02T00:00:00.000Z" },
  ]);
  store.upsertModerationFlag(groupA, bob, {
    warnCount: 2,
    lastRule: "link",
    reasons: ["One", "Two"],
  });
  r = await delReq(
    `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(bob)}?accountEpoch=${epoch}`,
  );
  equal("DELETE member warnings clears all", r.status, 200);
  equal("bob warnings empty", store.getUserWarnings(groupA, bob).length, 0);
  equal("bob moderation flag cleared", store.getModerationFlag(groupA, bob), null);

  // Validation
  equal(
    "invalid warning group rejected",
    (
      await delReq(
        `/warnings/${encodeURIComponent(alice)}/${encodeURIComponent(bob)}?accountEpoch=${epoch}`,
      )
    ).status,
    400,
  );
  equal(
    "invalid warning index rejected",
    (
      await delReq(
        `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(bob)}/bad?accountEpoch=${epoch}`,
      )
    ).status,
    400,
  );
  equal(
    "clearing nonexistent member returns 404",
    (
      await delReq(
        `/warnings/${encodeURIComponent(groupA)}/${encodeURIComponent(bob)}?accountEpoch=${epoch}`,
      )
    ).status,
    404,
  );

  // Replaced account refusal
  const staleWarnEpoch = epoch;
  store.advanceAccountEpoch();
  epoch = store.accountEpoch();
  equal(
    "DELETE single warning refuses stale epoch",
    (
      await delReq(
        `/warnings/${encodeURIComponent(groupB)}/${encodeURIComponent(lidLateMapped)}/0?accountEpoch=${staleWarnEpoch}`,
      )
    ).status,
    409,
  );
  equal(
    "DELETE member warnings refuses stale epoch",
    (
      await delReq(
        `/warnings/${encodeURIComponent(groupB)}/${encodeURIComponent(lidLateMapped)}?accountEpoch=${staleWarnEpoch}`,
      )
    ).status,
    409,
  );
  equal(
    "stale warning delete preserved store",
    store.getUserWarnings(groupB, lidLateMapped).length,
    1,
  );

  section("frontend pure data helpers");
  equal("cleanPeerLabel strips raw JIDs", cleanPeerLabel(alice), null);
  equal("cleanPeerLabel keeps names", cleanPeerLabel("  Alice  "), "Alice");
  equal(
    "normalizeKeywordDraft strips # and lowercases",
    normalizeKeywordDraft(" #Rules "),
    "rules",
  );
  equal("formatMoney formats amount and code", formatMoney(120.5, "usd", "en"), "120.5 USD");
  const flat = flattenTodos([
    {
      user_id: alice,
      ownerName: "Alice",
      tasks: ["Task A", { text: "Done", done: true }, "Task B"],
    },
  ]);
  equal("flattenTodos keeps open tasks with indices", flat.length, 2);
  equal("flattenTodos preserves original index", flat[1].index, 2);
  const totals = computeUnsettledTotals([
    {
      id: 1,
      group_id: "g",
      debtor_id: alice,
      creditor_id: bob,
      amount: 10,
      currency: "USD",
      description: null,
      created_at: 1,
      settled: false,
      settled_at: null,
    },
    {
      id: 2,
      group_id: "g",
      debtor_id: alice,
      creditor_id: bob,
      amount: 25,
      currency: "USD",
      description: null,
      created_at: 2,
      settled: true,
      settled_at: 3,
    },
    {
      id: 3,
      group_id: "g",
      debtor_id: alice,
      creditor_id: bob,
      amount: 40,
      currency: "EGP",
      description: null,
      created_at: 3,
      settled: false,
      settled_at: null,
    },
  ]);
  equal("computeUnsettledTotals ignores settled debts", totals.length, 2);
  equal("computeUnsettledTotals sorts by total desc", totals[0].currency, "EGP");
} catch (error) {
  ok("data API tests run cleanly", false, error?.stack || String(error));
} finally {
  groupMetadataCache.flushAll();
  server.closeAllConnections?.();
  io.close();
  server.close();
  finish();
}
