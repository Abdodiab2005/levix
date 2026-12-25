# A0 evidence: permission matrix

Generated on 2026-12-25 from Core `b91a607` by calling the real `evaluateCommandGates` with default settings, a temporary data directory and a fake socket: 71 commands, 497 cells. The linked account is a group admin in the test group.

Roles: `M` member, `GA` WhatsApp group admin, `BA` bot admin, `O` bot owner who is not a group admin. `✓` runs, `·` is refused. "Reaction" says whether a reaction rule may run the command. "AI tools" lists tools that use the command's permission.

This is the direct command, for example `!kick`. `!group kick` follows other checks today, see [a0.md](a0.md). Tools without a command permission: `web_search`, `search_wikipedia`, `search_news`, `fetch_url`, `get_datetime`, `calculate`, `search_levix_docs`, `open_levix_doc_section`.

| Command | Default level | Chat | Flags | Group: M GA BA O | Private: M BA O | Reaction | AI tools |
|---|---|---|---|---|---|---|---|
| `autodelete` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | yes |  |
| `autoschedule` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | no |  |
| `blacklist` | ADMINS_OWNER | group | user admin | · ✓ ✓ · | · · · | no |  |
| `block` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | no |  |
| `calc` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `debt` | MEMBERS | private |  | · · · · | ✓ ✓ ✓ | no |  |
| `deleteschedule` | ADMINS_OWNER | all | user admin | · ✓ ✓ · | · ✓ · | no | cancel_reminder |
| `digit` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `gemini` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no | generate_image |
| `group` | ADMINS_OWNER | group |  | routes | routes | no |  |
| `group:add` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | no |  |
| `group:all` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | yes |  |
| `group:antiforward` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:antilink` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:antispam` | ADMINS_OWNER | group | user admin | · ✓ ✓ · | · · · | yes |  |
| `group:approveall` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | yes |  |
| `group:clearwarns` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:deletenote` | ADMINS_OWNER | all | user admin | · ✓ ✓ · | · ✓ · | no |  |
| `group:demote` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | no |  |
| `group:flagged` | ADMINS_OWNER | group | user admin | · ✓ ✓ · | · · · | yes |  |
| `group:kick` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | yes, add only |  |
| `group:media` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:members` | MEMBERS | group |  | ✓ ✓ ✓ ✓ | · · · | yes |  |
| `group:note` | ADMINS_OWNER | all |  | · ✓ ✓ ✓ | · ✓ ✓ | yes |  |
| `group:policy` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | yes |  |
| `group:promote` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | no |  |
| `group:removeall` | OWNER_ONLY | group | user admin, bot admin | · · · · | · · · | no |  |
| `group:rules` | MEMBERS | group |  | ✓ ✓ ✓ ✓ | · · · | yes |  |
| `group:save` | ADMINS_OWNER | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:setname` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | no |  |
| `group:setpp` | ADMINS_OWNER | group | user admin, bot admin | · ✓ ✓ · | · · · | no |  |
| `group:setrules` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:setwarn` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:tagadmins` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | yes |  |
| `group:warn` | ADMINS_ONLY | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:warns` | ADMINS_OWNER | group | user admin | · ✓ ✓ · | · · · | no |  |
| `group:welcome` | ADMINS_OWNER | group | user admin | · ✓ ✓ · | · · · | no |  |
| `help` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `lang` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `listschedules` | ADMINS_OWNER | all | user admin | · ✓ ✓ · | · ✓ · | yes |  |
| `loop` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `md` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `memory` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no | save_memory, search_memory, forget_memory, summarize_chat |
| `mod` | ADMINS_OWNER | group |  | · ✓ ✓ ✓ | · · · | yes |  |
| `notes` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `pack` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `packs` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `perm` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | yes | grant_role, revoke_role, list_roles |
| `ping` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `poll` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no | create_poll |
| `prayer` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `qr` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `rand` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `restart` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | no |  |
| `schedule` | ADMINS_OWNER | all |  | · ✓ ✓ ✓ | · ✓ ✓ | no | create_reminder |
| `score` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `send` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `setprefix` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | yes |  |
| `shortlink` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `status` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | yes |  |
| `sticker` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `stickers` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `stopbot` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | no |  |
| `stt` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes | transcribe_audio |
| `todo` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | no |  |
| `toimage` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `translate` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
| `tts` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes | speak |
| `unblock` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | no |  |
| `update` | OWNER_ONLY | all |  | · · · ✓ | · · ✓ | yes |  |
| `weather` | MEMBERS | all |  | ✓ ✓ ✓ ✓ | ✓ ✓ ✓ | yes |  |
