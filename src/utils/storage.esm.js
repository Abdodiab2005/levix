// ESM version of storage utilities.
//
// Same story as storage.cjs: one SQLite file, src/db/store.cjs holds the
// queries, and this module re-exports them so the ESM handlers, middleware and
// helpers keep the synchronous calls they were written against. Both halves
// share one singleton.

import store from "../db/store.esm.js";

// ===== Bot settings =====
export const getBotSetting = store.getBotSetting;
export const saveBotSetting = store.saveBotSetting;
export const deleteBotSetting = store.deleteBotSetting;

// ===== Group settings =====
export const getGroupSettings = store.getGroupSettings;
export const saveGroupSettings = store.saveGroupSettings;
export const getAllGroupSettings = store.getAllGroupSettings;
export const upsertGroupDirectory = store.upsertGroupDirectory;
export const getGroupDirectory = store.getGroupDirectory;
export const getAllGroupDirectory = store.getAllGroupDirectory;
export const accountEpoch = store.accountEpoch;
export const advanceAccountEpoch = store.advanceAccountEpoch;
export const clearWhatsAppDirectory = store.clearWhatsAppDirectory;
export const isPairedSession = store.isPairedSession;
export const resolveUserPhone = store.resolveUserPhone;
export const describePeer = store.describePeer;

// ===== Warnings =====
export const getUserWarnings = store.getUserWarnings;
export const saveUserWarnings = store.saveUserWarnings;
export const clearUserWarnings = store.clearUserWarnings;
export const getAllWarnings = store.getAllWarnings;
export const getModerationFlag = store.getModerationFlag;
export const upsertModerationFlag = store.upsertModerationFlag;
export const clearModerationFlag = store.clearModerationFlag;
export const listModerationFlags = store.listModerationFlags;

// ===== Shared data limits =====
export const MAX_TASKS = store.MAX_TASKS;
export const MAX_TASK_CHARS = store.MAX_TASK_CHARS;
export const MAX_DEBTS_PER_CHAT = store.MAX_DEBTS_PER_CHAT;
export const MAX_DESCRIPTION_CHARS = store.MAX_DESCRIPTION_CHARS;
export const MAX_CURRENCY_CHARS = store.MAX_CURRENCY_CHARS;
export const MAX_NOTE_KEYWORD_CHARS = store.MAX_NOTE_KEYWORD_CHARS;
export const MAX_NOTE_TEXT_CHARS = store.MAX_NOTE_TEXT_CHARS;

// ===== Todos =====
export const getUserTodos = store.getUserTodos;
export const saveUserTodos = store.saveUserTodos;

// ===== Notes =====
export const saveNote = store.saveNote;
export const getNote = store.getNote;
export const getAllNotes = store.getAllNotes;
export const deleteNote = store.deleteNote;
export const updateNote = store.updateNote;
export const getAllNotesFlat = store.getAllNotesFlat;

// ===== WhatsApp auth =====
// Only the wipe. Reads and writes go through src/auth/, which owns the
// serialisation; unlinking has to work with no socket alive to ask.
export const clearAuthState = store.authClearAll;

// ===== Pairing QR =====
export const saveQrCode = store.saveQrCode;
export const getQrCode = store.getQrCode;
export const deleteQrCode = store.deleteQrCode;

// ===== LID mapping (Baileys v7) =====
export const storeLidPnMapping = store.storeLidPnMapping;
export const storeLidPnMappings = store.storeLidPnMappings;
export const getLidForPn = store.getLidForPn;
export const getLidsForPn = store.getLidsForPn;
export const getLidsForPns = store.getLidsForPns;
export const getPnForLid = store.getPnForLid;
export const getAllLidMappings = store.getAllLidMappings;

// ===== Forward scores =====
export const incrementForwardScore = store.incrementForwardScore;
export const getForwardScore = store.getForwardScore;
export const getTopForwardedMessages = store.getTopForwardedMessages;

// ===== User metadata & bot roles =====
export const saveUserMetadata = store.saveUserMetadata;
export const rememberSavedName = store.rememberSavedName;
export const applyContactRecord = store.applyContactRecord;
export const getUserMetadata = store.getUserMetadata;
export const isUserOwner = store.isUserOwner;
export const isUserBotAdmin = store.isUserBotAdmin;
export const getAllOwners = store.getAllOwners;
export const getAllBotAdmins = store.getAllBotAdmins;
export const getAllUsers = store.getAllUsers;
export const setUserRole = store.setUserRole;
export const updateUserLastSeen = store.updateUserLastSeen;

// ===== Debts =====
export const addDebt = store.addDebt;
export const getDebt = store.getDebt;
export const updateDebt = store.updateDebt;
export const deleteDebt = store.deleteDebt;
export const listDebts = store.listDebts;
export const getRecentDebts = store.getRecentDebts;
export const getUnsettledDebtTotals = store.getUnsettledDebtTotals;
export const getRecentUnsettledDebts = store.getRecentUnsettledDebts;
export const countDebts = store.countDebts;

// ===== Dashboard counters =====
export const countGroups = store.countGroups;
export const countWarnings = store.countWarnings;
export const countTodos = store.countTodos;
export const getAllTodos = store.getAllTodos;
export const countNotes = store.countNotes;
export const countUsers = store.countUsers;

// ===== Scheduled messages =====
export const getSchedules = store.getSchedules;
export const getSchedule = store.getSchedule;
export const saveSchedule = store.saveSchedule;
export const setScheduleStatus = store.setScheduleStatus;
export const setScheduleDelivery = store.setScheduleDelivery;
export const deleteSchedule = store.deleteSchedule;
export const pauseAllSchedules = store.pauseAllSchedules;
export const countSchedules = store.countSchedules;

// ===== AI conversation history =====
export const deleteAllChatHistories = store.deleteAllChatHistories;

// ===== Keyword auto-delete =====
export const listAutoDeleteRules = store.listAutoDeleteRules;
export const getAutoDeleteRule = store.getAutoDeleteRule;
export const countAutoDeleteRules = store.countAutoDeleteRules;
export const insertAutoDeleteRule = store.insertAutoDeleteRule;
export const updateAutoDeleteRule = store.updateAutoDeleteRule;
export const deleteAutoDeleteRule = store.deleteAutoDeleteRule;
export const incrementAutoDeleteCounter = store.incrementAutoDeleteCounter;
export const resetAutoDeleteCounter = store.resetAutoDeleteCounter;
export const insertAutoDeleteLog = store.insertAutoDeleteLog;
export const listAutoDeleteLog = store.listAutoDeleteLog;
export const countAutoDeleteLog = store.countAutoDeleteLog;
export const clearAutoDeleteLog = store.clearAutoDeleteLog;
export const clearAutoDeleteOnUnlink = store.clearAutoDeleteOnUnlink;
