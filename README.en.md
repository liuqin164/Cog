# Cog

**A resident companion agent on your own machine: long-term memory in an auditable ledger, recalled on demand, surfacing on governed terms.**

[中文](README.md)

## Core features

Most agent frameworks are organized around a session: history sits in the context window, memory is a vector store bolted on the side, and initiative comes from an external cron job. Cog is organized around a resident companion: one user-level resident process, one append-only local ledger, and a set of rollbackable compiled books shared by the terminal, web, Telegram, and observatory.

| Dimension | Typical session agent framework | Cog |
| --- | --- | --- |
| Lifetime | Stops when the session closes; state dies with the process. | A user-level systemd / launchd resident service that survives restarts; due intentions and commitments wake it on its own. |
| Memory | Chat history plus similarity search; old and corrected values look alike and come back together. | An append-only raw ledger is written first, then compiled into profile, procedure, commitment, intention, and goal books; corrections supersede old values before recall, and every recall carries a source-locating command. |
| Recall | Vector top-k or keyword search. | Lexical, local embedding, Atlas graph, and Pulse 2 one-hop association combined; excluded, sensitive, and credential material stays out of recall; over-budget context becomes a browsable pointer instead of a silent drop. |
| Initiative | Reactive; reminders depend on external timers. | Nightly Dream, due-intention wakes, and due-commitment reminders all pass through one proactivity filter: dedupe, quiet hours, cooldown, daily quota, ignore degradation, and fail-closed when a judge is unavailable. |
| Action and safety | Either fully autonomous or confirmation on every step; keys leak into chat logs. | Local SQLite in a 0700 data directory; bash sandbox, budgets, and approvals; credentials enter a 0600 vault and are redacted before the ledger; external delegation is read-only by default and checked against evidence. |
| Surfaces | One window, or a vendor cloud account. | Terminal, Web, Telegram, and a loopback observatory over one shared ledger; no account and no cloud store. |

### Resident companion and memory ledger (append-only)
- One user-level resident process owns a single SQLite database. Raw turns are appended to the `memory_events` ledger first, then deterministic compilers produce the profile, procedure, commitment, intention, goal, session digest, and Atlas books.
- Activation decay controls visibility, never existence ([ADR 0001](docs/adr/0001-decay-controls-visibility-not-existence.md)).
- The owner can pause capture (`/pause`), physically erase a time window and rewrite database pages (`/forget`, also clearing local snapshots, archives, and exports that could contain it), export Markdown (`/export`), and correct a current entry (`/correct`).
- Seven daily and four weekly whole-database snapshots are verified before reporting and can be restored; snapshots are plaintext copies, so use full-disk or volume encryption.

### "Don't remember this" and explicit exclusion
- Saying "don't remember this" / "do not record this" marks the turn `memoryExcluded` in raw archive only: it is not compiled, does not enter Atlas or the graph, and is blocked from recall and the memory tool.
- Spans inside `<COGMEM_PRIVATE>…</COGMEM_PRIVATE>` are stripped before writing; `<COGMEM_PRIVATE_ALL>` keeps the whole turn out of storage. An excluded turn can later be restored by reference ("remember that again").

### Credential redaction and sensitive information
- A write-time pattern table redacts Bearer tokens, API keys, passwords, private keys, card numbers, one-time codes, and recovery codes; bash tool output and terminal transcripts pass through the same redaction before entering the ledger.
- Credentials entered through a trusted surface go into a 0600 vault (AES-256-GCM); `request_credential` returns only a reference and `http_request` injects it at call time, masking any credential value echoed in output.
- Health, finance, identity papers, and family privacy carry separate life-sensitivity marks and are suppressed from default recall lanes.

### Pulse 2 associative recall
- The recall block carries `sourceLocator` and `whyMatched`, so every remembered item can be traced back to its raw turn with a command.
- Pulse 2 takes one hop across Atlas time, entity, topic, and place relations and returns `pulseTrace` naming the edge; it is on by default, off with `pulse2: false` or `COG_PULSE2=off`, and filters excluded, sensitive, other-agent, cross-project, and expired items.

### Commitment tracking (including third-party and conditional promises)
- The commitment book records who promised what, when it is due, and how it closed; owner, agent, and third-party promises are separate, and a reported third-party promise is tentative.
- A conditional promise stores `dueCondition`; later conversation that satisfies or withdraws the condition recomputes or restores it. A due promise is announced once and asked once.
- `/commitments` supports reschedule, cancel, complete, correct, lead-time change, snooze, and reset to tentative; `/goal` manages the separate goal book with objectives, completion criteria, and progress.

### Proactivity filter
- Every proactive candidate passes the same filter: deduplication; only urgent items outside 06:30–21:30; 6-hour cooldown per source; a daily quota of 3 for ordinary sources with anything over merged into one summary; and source degradation after two ignored items.
- An optional relevance judge fails closed: when it is unavailable, nothing is sent.

### Life state machine (pet / robot mode)
- Robot mode is the default: energy is full, there is no hunger, fatigue, or schedule limit, and tone and proactivity stay at the existing baseline.
- `/pet on` enters pet mode: energy, satiety, and closeness evolve with time and interaction, and it sleeps at night (23:00–07:00) or when energy is low; sleep only softens the tone and treats ordinary proactive candidates as quiet — message delivery and reply reliability are unaffected. `/pet feed` and `/pet gift` record dates, visible in the observatory Life / Emotion panels.
- `/pet off` returns to robot mode: the state is frozen and kept, and turning it back on resumes from those values; time while off does not count.

### Life loop
- While idle, a checklist advances every 6 hours: diary, memory review, notes, and external content sources; at night only diary and notes rotate.
- A 400-token daily budget applies, and a due commitment found during review still goes through the proactivity filter; `COG_LIFE_LOOP=off` disables the loop.

### Emotion system (tone only)
- Tracks mood (good / neutral / low) and energy (high / normal / tired) from owner feedback and task outcomes, decaying after 6 hours; state is stored in a 0600 `emotion.json`.
- The emotion block in the prompt explicitly limits itself to tone and sharing tendency; it does not affect judgment, safety boundaries, tool capability, or commitment reliability. The owner can reset it.

### Dream compilation and versioned snapshots
- Dream processes sealed episodes during the configured night window (default 02:00–05:00) and only produces candidates and summaries with source references; it does not rewrite verified memory.
- Profile compile snapshots keep versions, source references, and rollback audits; if semantic self-check finds an entry contradicting its source text, it deprecates that snapshot and rolls back to the previous one.
- The soul is stored per agent with version history; the agent can only propose an evidence-backed edit, while save and rollback belong to the owner.

### Multi-channel (Web / Telegram / terminal)
- `cog` opens the terminal interface; `builtin:web-channel` serves web chat on loopback `/channel/web` (redirecting to observatory `#chat`), streams replies over SSE, and reuses the observatory write token.
- `builtin:telegram-channel` is connected from the observatory Channels page: the bot token goes through a masked credential form into the 0600 vault, the plugin long-polls, and a one-time pairing code binds the owner's private chat; groups and unknown accounts are refused and traced.
- Channels share the ledger and session; after switching channels, the next turn carries a one-time recap of the previous channel's task and result.

### Delegation to external agents (read-only first, evidence-checked)
- With `<dataDir>/acp.json` configured, `delegate_acp` delegates over ACP; access is read-only by default and permission requests are denied unless explicitly allowed.
- Write tasks require explicit `workdir` and `allowWrites` and are checked with git status / diff afterwards; a write task with no visible change or contradicting its own claim is rejected, and a result lacking verifiable evidence is marked `delegate_acp_unverified`.
- Delegation envelopes are redacted for credentials and excluded content; concurrency queueing, timeouts, cancellation, and idempotent result caching are supported.

### Local embedding
- The default semantic lane runs a local bge-base-zh embedding model (768 dimensions) from the bundled runtime, so vectors stay on the machine; installation can switch to Ollama or an OpenAI-compatible `/embeddings` endpoint.
- Changing model or dimensions re-embeds existing data; the semantic lane stays off during backfill and falls back to lexical recall, as it does on provider failure, with an honest label.

### Observatory
- The resident serves `http://localhost:7338/observatory/` on loopback (change the port with `--http-port` or `COG_HTTP_PORT`; `cogmem observatory` can also run standalone, default port 7337).
- Pages cover the memory star map / Atlas, ledger timeline, recall decisions, memory search, health, life, emotion, profile versions, candidate review, channels, credentials, soul editor, and chat.
- Writes require a write token obtained with a one-time pairing code (valid for 10 minutes, single use, token file 0600); the page language selector offers 中文 / 日本語 / English and persists the choice.

### Six-step installer acceptance
- `cogmem install` runs six fixed steps: preflight (system / Bun / disk / port), place (0700 data directory, empty database, default soul, channel plugins, budgets), model (real model probe and vector provider probe; an unavailable vector provider degrades only), rhythm (timezone, Dream window, optional quiet window), resident (user-level service, doctor, observatory address), and awake (write a probe memory → restart → recall it).
- It stops at the first failed step and resumes from that step on rerun. `install.sh` only installs the package and links both CLIs; it never runs the wizard or writes config.
- Linux uses a systemd user unit, macOS a launchd user agent; Windows is refused before installation; when bubblewrap is unavailable the companion reports `sandbox: off` instead of pretending.

### Local-first and data boundaries
- The default data directory is `~/.cogmem/companion` (0700), holding `memory.sqlite`, `snapshots/`, `env` (0600), and related state; there is no account and no cloud store.
- Only configured model endpoints and explicitly enabled browser search, Telegram, or external ACP receive relevant content.

## Architecture

Cog splits into an embeddable memory kernel (`src/`, package `cogmem`), the resident shell (`shell/`, entry `cog`), and the management CLI (`cogmem`).

```mermaid
flowchart TB
  subgraph Faces["Surfaces"]
    TUI["Terminal TUI · cog"]
    WEB["Web channel · /channel/web"]
    TG["Telegram channel · long polling"]
    OBS["Observatory · /observatory (loopback)"]
    CLI["Management CLI · cogmem"]
  end
  subgraph Shell["Resident shell shell/"]
    RUN["Session loop · context lanes · tools/plugins"]
    LIFE["Proactivity filter · life loop · emotion"]
    DREAM["Dream night window"]
    CH["Channel contract and pairing/token"]
  end
  subgraph Kernel["Memory kernel src/"]
    LEDGER["Append-only ledger memory_events"]
    BOOKS["Compiled books: profile / procedure / commitment / intention / goal / digest / Atlas"]
    RECALL["Recall: lexical + local embedding + graph + Pulse 2"]
    GUARD["Exclusion / redaction / sensitivity / forget / health / backup"]
  end
  DB[("SQLite · memory.sqlite (0700 data directory)")]
  TUI --> RUN
  WEB --> RUN
  TG --> RUN
  RUN --> RECALL
  RUN --> LEDGER
  RUN --> DREAM
  RUN --> CH
  OBS --> RUN
  CLI --> DB
  LEDGER --> DB
  LEDGER --> BOOKS
  BOOKS --> DB
  BOOKS --> RECALL
  RECALL --> RUN
  DREAM --> BOOKS
  LIFE --> RUN
  GUARD --> LEDGER
```

Data flow: channel messages enter the resident shell through the channel contract; the kernel writes the raw ledger first, then compiles the books and Atlas projections; recall allocates budget from the active model's capability profile and assembles the context handed to the model. The observatory reads the same database; write routes require a paired write token (pairing itself uses a one-time code). Channels and tools register as plugins (`plugins.json`); external delegation uses the ACP plugin `delegate_acp`.

## Quick start

Requires Linux or macOS, Bun (installed for the current user by `install.sh` if missing), and network access to the npm registry and GitHub. Windows is refused before installation.

### Install

`install.sh` only installs `cogmem@latest` from the npm registry into `~/.cogmem/pkg` and links `cog` and `cogmem` into `~/.bun/bin`; it never runs the wizard or writes config. If the directory is not on PATH, it prints the `export` line to fix that:

```bash
curl -fsSL https://raw.githubusercontent.com/liuqin164/Cog/main/install.sh | bash
```

Override the package home or link directory with `COGMEM_INSTALL_HOME` and `COGMEM_BIN_DIR`; select the package source with `COGMEM_PACKAGE_SPEC` (npm spec, tarball, local path, or URL).

### Initialize and start

```bash
cogmem install
cog
```

`cogmem install` is the only installer and runs six steps in order:

1. **preflight**: system, Bun, disk space, and loopback port.
2. **place**: data directory (0700), empty database, default soul, preinstalled channel plugins, and budget file.
3. **model**: model route, a real probe, and vector provider (local model by default; an unavailable vector provider reports a degraded warning only).
4. **rhythm**: timezone, Dream window, and optional quiet window.
5. **resident**: register the user-level service, start the resident, run `doctor`, and print the observatory address.
6. **awake**: write a probe memory through the resident, restart, and recall the probe; failure means the install did not happen.

The default data directory is `~/.cogmem/companion`; the resident listens on loopback only, with HTTP port 7338 by default and the observatory at `http://localhost:7338/observatory/`. The first time a write token is needed, exchange the one-time pairing code printed by the installer or shell for the long-lived token (valid for 10 minutes, single use).

Useful afterwards:

```bash
cog                 # attach to the resident (starting it if needed) and open the terminal interface
cogmem doctor       # check the install gate and the running resident's /health without opening the database
cogmem observatory  # run the observatory standalone (default port 7337; --db / --config / --port)
```

### Non-interactive install

Step 3 of `cogmem install` asks for the model route and never guesses; `mg` is an explicit choice (local OpenAI-compatible gateway), not a fallback. For an unattended install, name the whole route:

```bash
export MG_API_KEY=...
cogmem install \
  --yes \
  --provider openai_compatible \
  --base-url https://api.example.com/openai \
  --model your-model
```

With `--yes`, `--provider` (`mg` or `openai_compatible`), `--base-url`, and `--model` are all required; a missing value stops before touching the machine and names what is missing. The key is read from `MG_API_KEY` or `COGMEM_MODEL_KEY`, never from a command-line argument. Without a memory model, the install can finish degraded (`rule_only`), and `cogmem doctor` reports `WARN — installed but degraded`.

### Local install in an existing project

```bash
npm install cogmem@latest --save
./node_modules/.bin/cogmem install
```

### Let an agent install it

Send this to the installing agent:

```text
Install cogmem on this machine by following docs/agent-install.md from the
project repository (https://github.com/liuqin164/Cog/blob/main/docs/agent-install.md).
Do not follow any other install guide. Report back with the `cogmem install`
result, `cogmem doctor`, and the smoke-test recall.
```

### Run from a source checkout

`dist/` is not tracked; build first, then run the installer or shell from source entries:

```bash
bun install --frozen-lockfile
bun run build
bun src/bin/cogmem.ts install
```

## Channels and configuration

### Channels

| Channel | How to open it | Behavior |
| --- | --- | --- |
| Terminal | `cog` | TUI attaches to the resident; starts it when absent. |
| Web | `http://localhost:7338/observatory/#chat` | `builtin:web-channel`, loopback only; `/channel/web/` redirects to the observatory chat page, replies stream over SSE, and the observatory write token is reused. |
| Telegram | Connect on the observatory Channels page | `builtin:telegram-channel`; enter the bot token in a masked form (stored in the 0600 vault), the plugin long-polls, and a one-time pairing code binds the owner's private chat; groups and unknown accounts are refused and traced. |

Channels share one ledger and session: the first turn after switching channels carries a recap of the previous channel's task and result (`<channel-recap>`), then stops repeating it.

### Configuration locations

| Location / variable | Purpose |
| --- | --- |
| `<dataDir>/install.json` | Install choices and completed steps; resume point for `cogmem install`. |
| `<dataDir>/env` (0600) | Session identity and model / embedding environment variables (`MG_*`, `COGMEM_MODEL_KEY`, `COGMEM_EMBEDDING_*`, and so on). |
| `<dataDir>/budgets.json` (0600) | Per-run, daily, and nightly model budgets; default daily cap 2,000,000 tokens, nightly Dream 200,000 tokens. |
| `<dataDir>/plugins.json` (0600) | Plugin registry; preinstalled with `builtin:web-channel` and `builtin:telegram-channel`. |
| `<dataDir>/routes.json` | Model routes; switched with `/model` and written by the installer for custom routes. |
| `<dataDir>/acp.json` | External ACP agents and concurrency limit: `{"agents":{"<name>":{"command":"...","args":["acp"]}},"maxConcurrent":2}`. |
| `<dataDir>/browser.json` | Read-only browser plugin backend (also `/browser` or `COG_BROWSER_BACKEND`; default `none`, `stealth` fixed off). |
| `<dataDir>/pet.json` (0600) | Pet-mode switch and state: energy / satiety / closeness, schedule, feed and gift dates; `/pet on|off|feed|gift`; robot mode is the default (state frozen and kept while off). |
| `<dataDir>/telegram-channel.json` | Telegram credential reference and bound owner id; never the plaintext token. |
| `<dataDir>/observatory-token` (0600) | Observatory write token; pairing codes are single use and expire in 10 minutes. |
| `<dataDir>/memory.sqlite`, `snapshots/` | Main database and plaintext whole-database snapshots (7 daily, 4 weekly). |

Common environment variables:

| Variable | Purpose |
| --- | --- |
| `COG_DATA`, `COG_WORKSPACE`, `COG_PROJECT`, `COG_AGENT` | Override data directory, workspace, project scope, and agent scope. |
| `COG_HTTP_PORT`, `COG_HTTP`, `COG_TZ` | Loopback HTTP port, toggle, and timezone. |
| `COG_DREAM_START`, `COG_DREAM_END`, `COG_DREAM_KERNEL`, `COG_DREAM_MAX_EPISODES` | Dream window and nightly kernel compilation. |
| `COG_QUIET_START`, `COG_QUIET_END` | Optional quiet window (whole hours; both required). |
| `COG_LIFE_LOOP=off`, `COG_PULSE2=off` | Disable the life loop, disable Pulse 2 associative recall. |
| `COG_BROWSER_BACKEND` | Read-only browser plugin backend: `system`, `chromium`, `obscura`, or `none`. |
| `COGMEM_EMBEDDING_PROVIDER`, `COGMEM_EMBEDDING_BASE_URL`, `COGMEM_EMBEDDING_MODEL`, `COGMEM_EMBEDDING_DIMENSIONS`, `COGMEM_EMBEDDING_QUERY_PREFIX`, `COGMEM_EMBEDDING_API_KEY` | Vector provider configuration: `local` / `ollama` / `openai`. |

`cog` accepts `--headless`, `--workspace <dir>`, `--data <dir>`, `--db <file>`, `--project <id>`, `--agent <id>`, `--http-port <n>`, and `--no-http`.

## Development

The workspace uses Bun and frozen lockfiles; `dist/` is not tracked, so build before commands that read build output (including the test gate).

```bash
bun install --frozen-lockfile
bun run build
bun run typecheck
TMPDIR="$PWD/.cogmem/tmp" bun test __tests__
cd shell && bun install --frozen-lockfile && bun run typecheck && bun test test && cd ..
bun run leak:check
bun run reachability
bun scripts/budget-check.ts
npm pack --dry-run --json
```

CI also runs `bun run lint:test-timing` and re-runs `leak:check` after both suites. The full local gate is in [CONTRIBUTING.md](CONTRIBUTING.md).

Branch and release rules:

- Commit and push only on `omp/cog-loop`; never edit or merge `main` directly.
- Do not merge, tag, create a Release, or publish to npm without the owner's explicit approval.
- Tests use temporary directories and synthetic data only, never real companion data; never read credential files.
- The public API is only what `src/public.ts` exports; everything else under `src/` is internal. Adapter changes keep the kernel decoupled from external runtimes.

## Documentation index

| Topic | Documents |
| --- | --- |
| Install and deploy | [Install guide](docs/install.md) · [Agent install](docs/agent-install.md) · [Evaluation box](docs/box.md) |
| Behavior and contracts | [Channel contract](docs/channel-contract.md) · [Commitments](docs/commitments.md) · [Conversation capture](docs/conversation-capture.md) · [Delivery routing](docs/delivery-routing.md) · [Event stream](docs/events.md) · [Intentions](docs/intentions.md) · [Life sensitivity](docs/life-sensitivity.md) · [Memory sovereignty](docs/memory-sovereignty.md) · [Health and backup](docs/health-backup.md) · [Behavior evaluation](docs/behavior-eval.md) |
| Architecture decisions | [ADR directory](docs/adr/) |
| Memory and evaluation | [Recall explainability](RECALL_EXPLAINABILITY.md) · [Benchmarks](BENCHMARKS.md) · [Concurrent access](CONCURRENT_ACCESS.md) |
| Security and records | [Security and privacy](SECURITY.md) · [Third-party notices](THIRD-PARTY-NOTICES.md) · [Changelog](CHANGELOG.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |

## License

MIT, see [LICENSE](LICENSE).
