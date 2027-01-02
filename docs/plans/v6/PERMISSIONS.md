# Permissions per person and per group

Status: owner direction of 2027-01-02. Steps 1 to 5 below are not built yet.

## Decided

- The owner sets rights for each added person in the panel, separately for each group.
- A person with "send to another chat" sends at once. Nobody confirms.
- Without that right, the send becomes a request. The owner approves or rejects it.
- Settings choose where the request shows: panel notifications, the owner's chat with themself, and the chat the request came from.
- This is the full feature, not a first cut.

## Model

A **profile** belongs to one person in one scope. A scope is a group JID or `private`. There is no "all groups" scope. The panel may copy a profile to other groups.

A profile holds **grants**: `command:<name>` (`command:group:<sub>` for `!group`), and the actions `action:send_elsewhere`, `action:schedule`, `action:ai`.

Check order, first match wins:

1. The bot owner has every right and no profile.
2. A command that is switched off stays off.
3. WhatsApp requirements still apply: a command that needs a group admin or an admin linked account is refused without one. A grant does not replace them.
4. `OWNER_ONLY` commands cannot be granted.
5. A profile exists for this person and scope: only its grants are allowed.
6. No profile: today's command levels and bot-admin role apply, unchanged.

Rule 6 means an upgrade changes nothing for anyone. Rights move only after the owner saves a profile.

People are matched with the shared identity helpers. Only verified PN and LID mappings join two ids.

## Approval requests

A request records who asked, from which chat, the action, the destination and an expiry of 10 minutes. It lives in memory with the file it would send, so a restart drops it. Only the owner's approve or reject counts, checked on the sender of the press. The send re-checks account, destination and rights at approval time.

Surfaces, each a setting: panel notifications (on), the owner's own chat (on), the source chat (off). WhatsApp surfaces use the interactive message module. A reaction or a text reply works where buttons do not.

## Steps

1. Tables (appended migration), a store module, and rule 5 inside `authorize`. No behavior change without a profile. Backup and unlink handle the tables like other account data.
2. Panel: Roles screen, one person, one group, grant list.
3. Approval requests, the three surfaces and their settings.
4. Android notification with approve and reject.
5. AI tools and schedules use the same check (A1 step 8).

## Open

- May a grant let a person who is not a WhatsApp group admin run moderation such as `!kick` or `!mod`? Rule 3 says no until the owner says otherwise.
