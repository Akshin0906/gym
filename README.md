# Gym

[![CI](https://github.com/Akshin0906/gym/actions/workflows/ci.yml/badge.svg)](https://github.com/Akshin0906/gym/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live-demo-b7ff3c?style=flat&labelColor=171717)](https://workout-tracker-ay9.pages.dev)

Gym is a mobile-first, offline-first workout tracker for planning hypertrophy
training, logging sets quickly, reviewing progress, and working with a
confirmation-gated AI coach.

<p align="center">
  <a href="https://workout-tracker-ay9.pages.dev">
    <img src="docs/screenshots/today.png" width="360" alt="Gym Today screen showing a planned workout and recent training summary" />
  </a>
</p>

**[Try the live app](https://workout-tracker-ay9.pages.dev)** — the exercise
library and all local workout features work without an account. Cloud snapshots
and the AI Coach require private credentials and are intentionally not
enabled for public visitors.

## What it demonstrates

- An installable React PWA that remains useful offline and stores workout data in
  IndexedDB through Dexie.
- Complete exercise, program, workout, history, backup, and analytics flows built
  for a phone-sized gym interface.
- Cloudflare Pages Functions and D1 endpoints with session hashing, atomic rate
  limiting, version-checked snapshots, lease ownership, idempotent receipts, and
  stale-write protection.
- An AI Coach that may propose memories, exercises, programs, or workout changes,
  but cannot mutate trusted training data until the user confirms the action on
  the phone.
- A failure-aware local automation bridge with bounded retries, durable spooling,
  constrained Codex execution, and recovery across interrupted sessions.

## Product tour

- **Today:** resume an active workout or start the next session in the active
  program. The weekly goal is three workouts. Two completed workouts with
  at least one working set each extend the streak.
- **Workout:** compare prior performance, log/edit/delete sets, and swap exercises.
- **Programs and library:** build reusable training templates, reorder sessions,
  edit targets, and manage custom exercises without losing history.
- **History and stats:** review completed sessions, 12 weeks of consistency,
  a weekly heatmap of direct sets by muscle, and estimated one-rep-max trends.
  The charts keep loads recorded with different measures separate.
- **Coach and AI Memory:** chat over a bounded training context and explicitly
  approve every proposed data change. Edit your goals, schedule, equipment,
  preferences and limitations in **Settings → AI Memory → Athlete profile**.
  Coach receives your weekly target, recent workouts with their original plans
  and earlier performance grouped by lift. Pausing AI Memory hides your profile,
  notes and summaries from new requests. Both coaching surfaces are given the same
  dated, source-linked evidence guide
  ([automation/evidence_guide.md](automation/evidence_guide.md)), because
  neither runtime model has browsing or tools.
- **Settings** lets you pair a device, restore workouts from the latest cloud
  snapshot, or export and import a JSON backup. You can also request persistent
  browser storage.

## Architecture

```mermaid
flowchart LR
    User[Phone or desktop] --> PWA[React PWA]
    PWA <--> IDB[(IndexedDB / Dexie)]
    PWA <--> Edge[Cloudflare Pages Functions]
    Edge <--> D1[(Cloudflare D1)]
    Bridge[Local automation bridge] <--> Edge
    Bridge <--> Codex[Codex App Server]
```

### Coaching claims

The supervisor decides what evidence a briefing is *allowed* to rest on, and it
is deliberately conservative about what it can know:

- A current emergency-warning report or an explicit planned rest day settles the
  call; ordinary training advice is rejected outright rather than merely
  discouraged. An ordinary illness gets ordinary rest advice, not urgent care.
- The keyword screen is a floor, never a ceiling. A current first-person report
  it does not recognize is still citable evidence for stopping, so a serious
  symptom no lexicon anticipated cannot be reasoned away as "no rule matched".
- Adherence to a rep target, readiness to add load, and comparable observed
  performance are three separate questions. Beating the target keeps its own
  progression evidence; falling short stays observable with its uncertainty.
- Loads recorded under different conventions are never compared and never
  converted, and an unrecorded legacy load is read as pounds for description
  only — never paired with a recorded one to claim progress.
- Deloads can be planned or reactive and have no universal cadence.

IndexedDB remains the trusted workout store. D1 holds an authenticated snapshot
mirror plus the Coach queue, transcript, action reservations, and receipts. The
bridge receives a narrowly scoped automation credential; the constrained Codex
subprocess receives neither that secret nor network/tool access. See
[automation/README.md](automation/README.md) for the detailed bridge and daily
briefing design.

## Engineering highlights

- **Offline and resilient:** route chunks and assets are precached, active
  workouts survive reloads, and backup imports validate the complete graph before
  replacing any local data. A durable IndexedDB revision counter is advanced in
  the same transaction as every trusted local change — including a correction to
  a historical set — so the uploader knows the mirror is behind even when no
  workout timestamp moved.
- **Honest measurement:** exercises can record what their weight number means
  (total, per dumbbell, machine setting, bodyweight, assistance). Legacy rows stay
  unlabelled and are read exactly as before, tonnage is only summed where it is
  defined, and one-rep-max estimates are omitted where they would be meaningless.
- **Race-safe cloud writes:** snapshot compare-and-swap, reservation ownership,
  logout fencing, and exact receipt replay prevent duplicate or stale Coach
  actions.
- **Safe rendering:** assistant Markdown supports GFM tables and links without
  accepting raw HTML, while user-authored messages remain plain text.
- **Release discipline:** the repository runs TypeScript, ESLint, Vitest, Python
  automation tests, SQLite smoke tests, migration checks, shell validation, an
  npm security audit, and a production build in CI.

## Stack

- React 19, TypeScript, Vite, Tailwind CSS, and React Router
- Dexie and IndexedDB for local-first persistence
- Cloudflare Pages Functions and D1 for the cloud boundary
- Vitest plus Python/SQLite validation for application and backend behavior
- `vite-plugin-pwa` for the manifest, service worker, and installable experience

## Local development

Requirements: Node.js 22.22 or newer, npm 10.9 or newer, and Python 3.10 or
newer for the automation tests.

```bash
npm ci
npm run dev
```

Run the same core gate used by CI:

```bash
npm run validate
npm audit --audit-level=high
```

For local Pages Functions, copy `.dev.vars.example` to `.dev.vars`, use only
local throwaway values, build the app, and run Wrangler against an isolated D1
directory.

## Cloud deployment

The production configuration is in [wrangler.toml](wrangler.toml). Runtime
secrets belong in Cloudflare, never in Git:

```bash
npx --yes wrangler@4.119.0 pages secret put CLOUD_PAIRING_SECRET \
  --project-name workout-tracker
npx --yes wrangler@4.119.0 pages secret put CLOUD_AUTOMATION_SECRET \
  --project-name workout-tracker
```

Apply pending D1 migrations before deploying code that depends on them, then use
the pinned deployment script:

```bash
npx --yes wrangler@4.119.0 d1 migrations apply workout-tracker --remote
npm run deploy
```

`GET /api/cloud/version` reports the deployed backend so Settings can identify
it. It reads two optional Pages environment variables — `DEPLOY_COMMIT` and
`DEPLOY_ENVIRONMENT` — which are plain variables rather than secrets and can be
set wherever the project configures Pages variables. Both are optional: values
that are not a plain marker are dropped, and when neither is configured the
endpoint returns `null` instead of guessing. Settings renders that as an explicit
unavailable state.

The built app's own commit is baked in at build time from `CF_PAGES_COMMIT_SHA`,
`GITHUB_SHA`, or `git rev-parse`, and falls back to the same explicit
unavailable state.

## Security, privacy, and scope

- Workout data is local by default. The cloud feature is a version-checked
  single-user mirror, not an automatic multi-device merge service.
- Local automation state, logs, credentials, database snapshots, and build output
  are ignored by Git.
- The coaching and recovery features are informational training tools, not
  medical advice.

## License

No license has been selected. Until one is added, the source is publicly viewable
but is not licensed for third-party reuse.
