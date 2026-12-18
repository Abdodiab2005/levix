// file: /middleware/forward-tracking.middleware.js
import { createRequire } from "module";
import normalizeJid from "../utils/normalizeJid.esm.js";
import { incrementForwardScore } from "../utils/storage.esm.js";

const require = createRequire(import.meta.url);
const logger = require("../utils/logger.cjs");
const { isForwarded } = require("../utils/messageContent.cjs");

/**
 * Track forwarded messages and increment their score
 * @param {object} msg - WhatsApp message object
 */
export async function trackForwardedMessage(msg) {
  try {
    if (!isForwarded(msg.message)) {
      return false;
    }

    const messageId = msg.key.id;
    const groupId = msg.key.remoteJid;
    const senderId = normalizeJid(msg.key.participant || msg.key.remoteJid);

    // Only track forwarded messages in groups
    if (!groupId.endsWith("@g.us")) {
      return false;
    }

    // Increment the forward score
    const newScore = incrementForwardScore(messageId, groupId, senderId);

    logger.info(`[Forward Tracking] Message ${messageId} forwarded. New score: ${newScore}`);

    return true;
  } catch (error) {
    logger.error({ err: error }, "Error tracking forwarded message");
    return false;
  }
}
