// The CommonJS door onto storage.
//
// Everything lives in one SQLite file (src/db/db.cjs); src/db/store.cjs holds
// the queries. This module just re-exports them under the names the commands
// have always used — and yes, the API is synchronous, because SQLite is.
//
// The ESM half is src/utils/storage.esm.js; both point at the same singleton.

const store = require("../db/store.cjs");

module.exports = {
  // Bot Settings
  getBotSetting: store.getBotSetting,
  saveBotSetting: store.saveBotSetting,
  deleteBotSetting: store.deleteBotSetting,
  // Group Settings
  getGroupSettings: store.getGroupSettings,
  saveGroupSettings: store.saveGroupSettings,
  getAllGroupSettings: store.getAllGroupSettings,
  upsertGroupDirectory: store.upsertGroupDirectory,
  getGroupDirectory: store.getGroupDirectory,
  getAllGroupDirectory: store.getAllGroupDirectory,
  accountEpoch: store.accountEpoch,
  advanceAccountEpoch: store.advanceAccountEpoch,
  clearWhatsAppDirectory: store.clearWhatsAppDirectory,
  isPairedSession: store.isPairedSession,
  resolveUserPhone: store.resolveUserPhone,
  describePeer: store.describePeer,
  // Warnings
  getUserWarnings: store.getUserWarnings,
  saveUserWarnings: store.saveUserWarnings,
  clearUserWarnings: store.clearUserWarnings,
  getAllWarnings: store.getAllWarnings,
  getModerationFlag: store.getModerationFlag,
  upsertModerationFlag: store.upsertModerationFlag,
  clearModerationFlag: store.clearModerationFlag,
  listModerationFlags: store.listModerationFlags,
  getModerationApplied: store.getModerationApplied,
  commitModerationDecision: store.commitModerationDecision,
  markModerationNotice: store.markModerationNotice,
  markModerationKicked: store.markModerationKicked,
  // Shared data limits
  MAX_TASKS: store.MAX_TASKS,
  MAX_TASK_CHARS: store.MAX_TASK_CHARS,
  MAX_DEBTS_PER_CHAT: store.MAX_DEBTS_PER_CHAT,
  MAX_DESCRIPTION_CHARS: store.MAX_DESCRIPTION_CHARS,
  MAX_CURRENCY_CHARS: store.MAX_CURRENCY_CHARS,
  MAX_NOTE_KEYWORD_CHARS: store.MAX_NOTE_KEYWORD_CHARS,
  MAX_NOTE_TEXT_CHARS: store.MAX_NOTE_TEXT_CHARS,
  // Todos
  getUserTodos: store.getUserTodos,
  saveUserTodos: store.saveUserTodos,
  // Notes
  saveNote: store.saveNote,
  getNote: store.getNote,
  getAllNotes: store.getAllNotes,
  deleteNote: store.deleteNote,
  updateNote: store.updateNote,
  getAllNotesFlat: store.getAllNotesFlat,
  // QR Code
  saveQrCode: store.saveQrCode,
  getQrCode: store.getQrCode,
  deleteQrCode: store.deleteQrCode,
  // Forward Scores
  incrementForwardScore: store.incrementForwardScore,
  getForwardScore: store.getForwardScore,
  getTopForwardedMessages: store.getTopForwardedMessages,
  // User Metadata
  saveUserMetadata: store.saveUserMetadata,
  rememberSavedName: store.rememberSavedName,
  applyContactRecord: store.applyContactRecord,
  getUserMetadata: store.getUserMetadata,
  isUserOwner: store.isUserOwner,
  isUserBotAdmin: store.isUserBotAdmin,
  getAllOwners: store.getAllOwners,
  getAllBotAdmins: store.getAllBotAdmins,
  setUserRole: store.setUserRole,
  updateUserLastSeen: store.updateUserLastSeen,
  // LID Mapping (Baileys v7)
  storeLidPnMapping: store.storeLidPnMapping,
  storeLidPnMappings: store.storeLidPnMappings,
  getLidForPn: store.getLidForPn,
  getLidsForPn: store.getLidsForPn,
  getLidsForPns: store.getLidsForPns,
  getPnForLid: store.getPnForLid,
  getAllLidMappings: store.getAllLidMappings,
  // Debts
  addDebt: store.addDebt,
  getDebt: store.getDebt,
  updateDebt: store.updateDebt,
  deleteDebt: store.deleteDebt,
  listDebts: store.listDebts,
  getRecentDebts: store.getRecentDebts,
  getUnsettledDebtTotals: store.getUnsettledDebtTotals,
  getRecentUnsettledDebts: store.getRecentUnsettledDebts,
  countDebts: store.countDebts,
  // Dashboard counters + listings
  countGroups: store.countGroups,
  countWarnings: store.countWarnings,
  countTodos: store.countTodos,
  countNotes: store.countNotes,
  getAllTodos: store.getAllTodos,
  getAllUsers: store.getAllUsers,
  countUsers: store.countUsers,
  // Scheduled messages
  getSchedules: store.getSchedules,
  getSchedule: store.getSchedule,
  saveSchedule: store.saveSchedule,
  setScheduleStatus: store.setScheduleStatus,
  setScheduleDelivery: store.setScheduleDelivery,
  deleteSchedule: store.deleteSchedule,
  pauseAllSchedules: store.pauseAllSchedules,
  countSchedules: store.countSchedules,
  // AI conversation history
  deleteAllChatHistories: store.deleteAllChatHistories,
  // Keyword auto-delete
  listAutoDeleteRules: store.listAutoDeleteRules,
  getAutoDeleteRule: store.getAutoDeleteRule,
  countAutoDeleteRules: store.countAutoDeleteRules,
  insertAutoDeleteRule: store.insertAutoDeleteRule,
  updateAutoDeleteRule: store.updateAutoDeleteRule,
  deleteAutoDeleteRule: store.deleteAutoDeleteRule,
  incrementAutoDeleteCounter: store.incrementAutoDeleteCounter,
  resetAutoDeleteCounter: store.resetAutoDeleteCounter,
  insertAutoDeleteLog: store.insertAutoDeleteLog,
  listAutoDeleteLog: store.listAutoDeleteLog,
  countAutoDeleteLog: store.countAutoDeleteLog,
  clearAutoDeleteLog: store.clearAutoDeleteLog,
  clearAutoDeleteOnUnlink: store.clearAutoDeleteOnUnlink,
};
