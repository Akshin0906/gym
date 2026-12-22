# Coach automation

Only the chat bridge is active. The daily briefing, memory generation and
catch-up jobs are retired. The app computes trends from the workout log.
Existing cloud records remain available to authenticated readers. Legacy
write endpoints return HTTP 410 after automation authentication. The old
installation instructions are preserved [for reference](legacy-daily.md).

## Local Coach chat bridge

The Coach page uses a long-running bridge built on the stable Codex
App Server stdio protocol. It also uses the existing ChatGPT login rather than
an OpenAI API key.

- New Coach messages and retries use `gpt-6.3-astra` at `high` reasoning
  effort. The bridge checks the model's support for `high` during setup
  and selects the model on both fresh and resumed threads. Jobs queued by
  earlier clients retain their explicit effort. Historical messages keep
  their original model and effort.
- The phone sends the active session separately from the latest 12 completed
  sessions. Older visits retain original targets and recorded set measurements
  in a compact per-exercise history, up to 24 older visits per lift and 120,000
  bytes overall for those visits. Under pressure the phone drops whole visits
  and reports how many were omitted. The latest program never fills missing
  historical measurements. Profile fields are optional and synced with the
  phone snapshot. A rolling summary compares the last 12 Sunday-start weeks
  using the same calendar as Today. A memory pause omits the profile and notes
  from new requests. It leaves the current conversation and log intact.
- The composer shows the model name. Each Coach reply retains its original
  reasoning level in the transcript.
- One persistent Codex thread is stored per cloud conversation and resumed
  across bridge/App Server restarts.
- D1 remains the canonical transcript. If a saved Codex thread cannot resume,
  a new thread is seeded from the immutable job context and D1 transcript.
- Healthy resumed threads receive the fresh full workout context and current
  message without resending transcript history that the thread already owns.
  New and recovery threads receive the bounded D1 transcript seed as well.
- An explicit request to remember something for future conversations can produce
  a confirmation-gated `save_ai_note` proposal. Applying it writes a saved note
  on the phone and uploads a fresh snapshot; the Coach never writes memory
  silently or while memory is off in Coach Profile.
- Coach can also propose confirmation-gated program renames and full
  replacements, program archival, saved-workout replacement or removal, and
  custom-exercise creation. Program archival and saved-workout removal preserve
  workout history and logged sets; a new exercise is created in its own step so
  the phone can generate its trusted ID.
- The bridge has no inbound listener. It polls over HTTPS, renews an exclusive
  job lease, and sends a heartbeat. Empty claims back off from 2 seconds to a
  10-second cap, reset immediately after activity or restart, and continue
  emitting the independent 20-second heartbeat throughout idle waits.
- A validated completion is written to a private local spool before upload, so
  an outage does not consume a duplicate model turn.
- Codex receives no cloud secret. Apps, plugins, browser/computer use, hooks,
  goals, subagents, the shell tool, web search, and memories are disabled. Turns
  use a read-only sandbox with network access disabled and approval policy
  `never`.

Install or update the live Coach bridge with the following commands.

```bash
./automation/manage_chat_bridge.sh install
./automation/manage_chat_bridge.sh doctor
./automation/manage_chat_bridge.sh status
```

The bridge finds the CLI the same way as the daily runner, in the same order:
`WORKOUT_CHAT_CODEX_BIN`, then the ChatGPT app, then the legacy Codex app
(in each: `Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`,
the `codex-cli/bin/codex` launcher, then the older `Contents/Resources/codex`),
then `PATH`. The two releases ship separately, so each keeps its own copy of
the lookup; `test_chat_bridge.py` fails if their candidate orders differ.

The launch agent wraps the bridge in `caffeinate -s`, which prevents system
sleep while the Mac is connected to AC power. Runtime data lives under
`~/.workout-tracker-codex-chat`.

Operational logs are bounded: `logs/bridge.log` and App Server stderr rotate at
2 MiB with three backups. Launchd's otherwise-unbounded raw stdout/stderr are
discarded because the same bridge events are already captured by the rotating
log. Updates retain the active release plus the newest releases, prune rejected
completion diagnostics after 30 days or 50 files per category, and never prune
validated root completion spools awaiting upload.

The cloud worker contract is:

- `POST /api/chat/automation/heartbeat`
- `POST /api/chat/automation/jobs/claim`
- `POST /api/chat/automation/jobs/:id/lease`
- `POST /api/chat/automation/jobs/:id/complete`
- `POST /api/chat/automation/jobs/:id/fail`

All five requests authenticate with `X-Cloud-Automation-Secret`. Claimed jobs
must use `medium`, `high`, or `xhigh`. A missing value defaults to `high`. The
D1 CHECK constraints were widened by `migrations/0009_codex_chat_high_effort.sql`,
which rebuilds the three linked chat tables — preserving every row, index,
foreign key, and the `codex_chat_messages` AUTOINCREMENT high-water mark — and
keeps the two legacy values valid so no stored row is rewritten. Action plans use the typed DSL in `codex_chat_output_schema.json` and
are proposals only. After validating model output, the trusted bridge binds a
plan to both the claimed context's global `sourceStateHash` and the 64-character
lowercase `actionStateHashes[scope]` value as `sourceActionStateHash`. The model
cannot supply either trusted value. The phone must still validate and confirm
the proposal before applying a local IndexedDB transaction.
