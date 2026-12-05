# Changelog

## 5.0.4

- Baileys 7.0.2 and libsignal 6.0.1 harden WhatsApp handshakes, media downloads, retry receipts, and session logging. Baileys also acknowledges status updates so queued messages can keep arriving.
- Levix uses Baileys' bundled WhatsApp Web version for connections. Installation no longer patches Baileys.

## 5.0.3

- WhatsApp refused every new connection with 405 because Levix announced a fixed WhatsApp Web version that WhatsApp has retired. Levix now reads the current version from WhatsApp before each connection, through the WhatsApp proxy when one is set.
- `npm install` writes the current WhatsApp Web version into Baileys' bundled default (`scripts/patch-baileys-version.mjs`, shipped in the package). Offline, the install continues and Levix still reads the version on each connection.
- engine.io 6.6.13 fixes a high-severity advisory.

## 5.0.1

- Reaction rules can run supported commands with the reacting person's permissions. Existing rules keep their sender filters. Reactions from other people on messages authored by the linked account require an explicit rule setting.
- The reaction editor explains which commands are available and previews who can trigger a rule and what it will do.
- Levix Plus Auto Reply supports all chats, exclusions, or selected chats, with a separate group switch. It can reply, react, or stay silent. Existing chat selections carry forward.
- Login, Connection, and Overview are more compact. The account card keeps the current display name when WhatsApp replays older messages.
- Gemini chat history recovers from incompatible thought signatures without deleting the conversation.
