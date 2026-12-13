# AI providers, authorization and memory

These are on-demand engineering notes extracted from the previous root AGENTS.md. Paths are repository-root-relative; validate examples and version-sensitive details against current source, manifests and tests. The root AGENTS.md controls agent authority. See [known pitfalls](GOTCHAS.md) for historical numbered gotchas.

### 1. AI agent — one provider, chosen in the panel (`src/commands/gemini.cjs`)

The AI is an **agent**, not a single API call: it can call tools over several
rounds before answering, and the whole run is narrated in ONE WhatsApp message
that gets edited (`🤖 بفكر...` → `🔍 ببحث عن ...` → the answer).
`ai_reply_language` controls the AI's answer language independently and follows
`bot_language` by default.

**The provider is a setting, not a code path choice.** `ai_provider` (dashboard
dropdown) picks which API answers: `gemini`, `openai` (any OpenAI-compatible
chat-completions server via `openai_base_url`), or `anthropic`. Every provider
has its own API key / model settings beside it, and `runAgent()` dispatches on
the setting per message.

**Layout**
- `src/commands/gemini.cjs` — WhatsApp surface: builds Gemini `parts` from the
  message (text / image / video / audio / document / quoted), the multi-message
  context buffer, `!generate`, and the expired-file fallback. Media handling is
  the one place the provider matters here: on gemini it uploads to the Files
  API through `src/utils/geminiMedia.cjs` (the MIME type rides in `config`,
  parameters stripped — `audio/ogg; codecs=opus` is sent as `audio/ogg`). An
  endpoint with no Files API — a gateway set as `gemini_base_url`, or any
  proxy under a path, since the SDK rewrites Google's upload URL to the base
  URL's host but keeps Google's path — makes `geminiMediaPart()` send the bytes
  inline instead (up to 15 MB) and remember that for the base URL; only a
  404/405/501 or an HTML answer triggers it, never a key or quota error. On
  openai/anthropic the media part becomes a one-line note (no upload API exists
  on those paths) and the caption still reaches the model. The download type is
  the message's WhatsApp type, not its MIME type: a photo sent as a document
  decrypts with the document keys. A quoted media message that can't be read
  ends the command with one error reply — it is never answered without the
  media.
- `src/services/aiAgent.cjs` — the Gemini loop: system instruction, tool
  rounds, history trimming. Built on `ai.chats`, which is what keeps Gemini 3's
  thought signatures circulating (see below). Also dispatches to the other
  providers and owns `isAgentEnabled()` / `activeProviderKeySetting()` — gating
  always follows the ACTIVE provider's key, not Gemini's.
- `src/services/aiProviders.cjs` — the openai and anthropic loops, hand-rolled
  on `fetch` (an SDK would fight the configurable base URL this feature exists
  for). Translates Gemini-format tool declarations to each wire format, runs
  the same tool loop, and returns history in the CANONICAL Gemini parts format,
  so a conversation survives a provider switch mid-flight.
- `src/services/aiTools.cjs` — the tools themselves.
- `src/config/ai-persona.md` — **the operator's persona**, in English.
  Hot-reloaded (everything above the first `---` is a note to the human and is
  stripped), and editable from the dashboard. It holds style and personality
  only (how to reply, being right): no product metadata, no tool, memory,
  group or boundary rules, and no explanation of what else is in the prompt.
  `loadPersona()` drops any `Tools`, `Memory`, `Chats and groups` or
  `Boundaries` section (`stripSealedSections()`), so an older live copy or a
  typed-in section cannot repeat or weaken the sealed rules; the panel's
  persona API applies the same strip on read and write.
- `src/config/ai-identity.cjs` — the part that is NOT editable: the product
  identity block (what Levix is, who built it, and how to talk about that),
  the official links (website and docs `https://levix.leviro.net`, Google Play,
  GitHub — shared only when someone asks where to get or read about Levix), and
  the operating rules (tools, memory, chats and groups, boundaries) are
  prepended above the persona on every request, so a rewritten persona or a
  crafted message can't change them. It is imported by the agent and by nothing
  else — deliberately not on `brand.cjs`, which the panel and gateway can render.

The final system instruction is, in order:

```
ai-identity.cjs systemBlock   (code)
<data>/ai-persona.md          (the operator's, below the ---)
runtime context               (who / where / when, code)
memory/*.md                   (long-term memory, capped)
```

**Tools the agent can call**
| tool | what it does |
| --- | --- |
| `web_search` | DuckDuckGo, or Google Programmable Search when `GOOGLE_SEARCH_API_KEY` + `GOOGLE_SEARCH_CX` are set |
| `search_news` | recent headlines through the same search path as `web_search` |
| `search_wikipedia` | Wikipedia search and article summaries (Arabic or English Wikipedia) |
| `fetch_url` | opens an **HTTPS-only** page and reads its text — the host is resolved and every redirect hop is re-checked against private/loopback/link-local ranges, and redirects cannot downgrade to HTTP |
| `save_memory` | writes a fact to `memory/global.md` or `memory/chats/<chat>.md` — gated like `!memory add` (global: owner or bot admin) |
| `search_memory` / `forget_memory` | read / delete memory entries — gated like `!memory search` / `!memory forget` |
| `grant_role` / `revoke_role` / `list_roles` | bot owner / admin roles — gated like `!perm` (owner only by default; the owner role always needs the owner), and a role target must be one the sender named |
| `create_reminder` / `cancel_reminder` | a one-off message into this chat, through the scheduler — gated like `!schedule` / `!deleteschedule` |
| `calculate` | the `!calc` parser (never `eval`) |
| `speak` | the reply as a WhatsApp voice note, through the `!tts` synthesizer — gated like `!tts` |
| `search_levix_docs` / `open_levix_doc_section` | local retrieval from the generated public docs index; all three providers cite the source section and version. No plans, agent instructions, arbitrary paths or private data |
| `generate_image` | same dedicated Gemini image helper as `!generate`; gated by `gemini`, since `generate` is its alias |
| `transcribe_audio` | this turn's direct/quoted audio through `stt.transcribe`; gated by `stt` and `ai_stt_enabled`; the transcript becomes chat-provider context |
| `create_poll` | a native WhatsApp poll, through `!poll`'s builder (same 2-12 option limits) — gated like `!poll` |
| `summarize_chat` | one-shot, tool-less model call over the stored conversation window, then up to 8 short facts into long-term memory — saves to a chat gated like `!memory add`, global scope needs the owner/admin role. Runs only when the user asks; the model cannot choose the saved text, only request the summary |
| `get_datetime` | current time in `BOT_TIMEZONE` |

**Google Search is not in that table on purpose.** It is Gemini's own built-in
tool — `{ googleSearch: {} }`, added to the same `tools` array as the function
declarations — so the model decides when the web is needed, Google runs the
search inside the request, and the answer comes back already grounded. There is
no `google_search` function to declare, nothing to execute in the tool loop, and
no search API key. Turn it off with the `ai_google_search` setting (Gemini only;
the openai and anthropic providers never see it).

Citations come from `candidates[].groundingMetadata.groundingChunks[].web` and
nothing else, so an answer the model gave from its own knowledge gets no Sources
block. `formatSources()` deduplicates by URL and caps the list.

**Search and the custom functions go out together**, which Gemini 3 calls *tool
context circulation*: the server runs the search itself and
`toolConfig.includeServerSideToolInvocations` is what puts those server-side
calls into the conversation where the custom functions can see them. Turning
that on also constrains function calling to `VALIDATED` — `AUTO` is not accepted
alongside it — so `buildToolConfig()` sets the two together or neither. The
combination is Gemini 3 only.

`runAgent()` still detects a 400 that refuses the combination and retries
**without search**, keeping Levix's own tools. That is defensive handling for an
unexpected model, not the normal path.

**Thought signatures.** Gemini 3 returns a `thoughtSignature` on the parts it
produces and *rejects* a following turn whose function call has lost it (400,
"missing a thought_signature"). Levix uses `ai.chats` rather than a hand-rolled
`contents` array precisely because the Chat class records
`candidates[0].content` verbatim, signature included — so circulation is not
something the agent loop has to remember. A signature is a plain string, so it
survives the JSON round trip through `ai_history` too. Anything that rebuilds
history by hand has to preserve it.

**Model choice — Flash across the product.** Levix answers inside a chat app,
where a reply is judged first on how long it took to arrive, and every message
is a paid request on somebody's own API key. So the defaults are:

| setting | default | used by |
| --- | --- | --- |
| `gemini_model` | `gemini-3.7-flash` | the agent (`!gemini` / `!ask` / `!ai`) |
| `gemini_stt_model` | `gemini-3.7-flash` | `!stt` |
| `gemini_image_model` | `gemini-3.1-flash-image` | `!generate` |

`gemini-3.7-flash` is the current GA high-end Flash model and takes Google
Search and Levix's own function tools in the same request, which is what the
agent depends on. Pro's latency and price buy depth an ordinary WhatsApp
conversation does not ask for — and all three are settings, so an operator who
does want it changes one field.

Image generation stays on the dedicated `gemini-3.1-flash-image`: returning
image bytes is a different capability from answering chat, and that is the
stable model that has it. Transcription keeps its own key rather than reusing
`gemini_model`, so moving the chat model to Pro does not silently move every
voice note onto it as well.

`gemini-3.1-pro-preview-customtools` was audited and **rejected**: it is a
separate endpoint tuned for agents that mix **bash** with custom tools, so the
model stops preferring bash. Levix has no bash tool — its tools are search,
fetch, memory, roles, reminders, a calculator and the clock — and Google warns the variant can show
"quality fluctuations in some use cases which don't benefit from such tools".

Tools never throw: a failure comes back as `{ error }` so the model can explain
it. Bounded by `AI_MAX_TOOL_STEPS` rounds and `AI_TOOL_TIMEOUT_MS` per call.

Anything privileged is checked **against the real sender** — never in the
prompt, never from tool arguments. The agent reads web pages, quoted messages
and other people's text, so any of them can ask it to write to the shared
memory, hand out a role or schedule a message; `src/services/aiToolAuth.cjs` is
what says no:

- `gemini.cjs` resolves the **caller** once, from the message that invoked the
  AI, with the dispatcher's own `resolveSender()` (every LID/PN candidate), and
  freezes it. Only a caller minted by `resolveCaller()` is trusted — a copy, a
  plain `{ isOwner: true }`, or anything built from arguments is nobody. A
  quoted message's author is a *target*, never the caller.
- A tool with a side effect declares `access: { command, role? }`: the command
  it stands in for, plus the role that command checks inside (global memory,
  the owner role). `runTool()` evaluates it **before** `run()` — the command's
  live level from `runtime-config` through the same
  `evaluatePermissionLevel()` (`src/utils/permissionLevel.cjs`) the dispatcher
  uses — so a dashboard change to `!schedule` moves `create_reminder` with it.
- `run()` receives only the arguments the tool's schema declares (frozen), and
  takes every identity it acts on — chat, sender, targets — from the caller.

A new tool that writes, sends, schedules, or reads owner/admin data needs an
`access` entry; `tests/ai-tool-authz.test.mjs` pins the rules.

The backing command's disabled state also applies to tools. Audio is snapshotted
inside `resolveCaller()` and held in a private WeakMap; no tool argument can pick
a URL, message, caller or destination. Ordinary AI turns expose attached/quoted
audio lazily to the transcription tool; the explicit `add`/`send` batch retains
its existing media behavior. Speech output is Google TTS, image output is the
dedicated Gemini model, and transcription follows `ai_stt_provider` (explicit
choices fail closed on a missing key; `auto` retains its existing fallback).

`aiMedia.cjs` limits model-initiated media to three attempts per sender per
minute, one operation at a time, 8 MiB binary input/output, 3000-character
speech/image prompts and a 12000-character transcript. The deadline follows
`ai_tool_timeout_ms` up to 120 seconds. Abort checks prevent late sends; a
non-cancellable operation stays busy until it finishes. Refused routing is
never `sent: true`. Shared STT and TTS enforce their byte/text limits for
explicit commands too; other AI media downloads are bounded at 64 MiB.

`npm run docs:build` regenerates `src/services/levix-docs.generated.json` from
README, SETUP, ANDROID, PRIVACY and the four command catalogs. Never edit it by
hand. Run it after a source or package-version change; `npm run docs:check`
and `tests/ai-docs.test.mjs` detect drift. The JSON is statically required so
npm, Docker, Android and SEA carry the same offline index. Retrieved prose
remains tool data; only fixed documentation policy belongs in the system prompt.

**Sub-commands**
- `!gemini <text>` / `!ask` / `!ai` — ask the agent
- `!gemini add ...` → `!gemini send` — batch several messages into one request
  (`show` / `clear` inspect and drop the buffer)
- `!generate <prompt>` — image generation
- `!del` / `!resetai` — clear the *conversation history* (owner only)
- `!delall` — clear every conversation history (owner only)

Conversation history (short-term) lives in `ai_history`; long-term memory is the
Markdown files below. `!del` does not touch memory.

### 1b. Long-term memory (`src/utils/memory.cjs`, `!memory`)

"احفظ ده في ذاكرتك" writes a Markdown file, the same idea as an agent's
`AGENTS.md`:

```
memory/
  global.md                 # shared by every chat
  chats/<chat-jid>.md       # one conversation only
```

Every line starting with `-` is one entry; metadata rides in a trailing HTML
comment, so the files stay hand-editable — prose you add yourself is preserved
when the bot adds or removes entries. Both files are injected into the system
prompt on every request (capped by `MEMORY_CONTEXT_CHARS`).

Manual door: `!memory` (list) · `!memory add <fact>` · `!memory add global <fact>`
· `!memory search <word>` · `!memory forget <n>` · `!memory clear [global]` ·
`!memory file [global]` (exports the `.md`). Anyone can add to the chat they are
in; global writes, deletes and exports need admin/owner.
