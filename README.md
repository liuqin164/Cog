# Cog

**A resident companion agent with a governed long-term memory.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A companion that forgets everything when the session ends is not a companion. And handing it a memory tool is not enough on its own: the tool can be installed and listed, the session asked about an earlier conversation, and the model still makes zero tool calls. The memory existed, was reachable, and never arrived.

Cog is built around that failure. It is one resident process on your own machine — one SQLite database, no Cog account, no cloud store — that stays alive between conversations, writes memory down as it happens, compiles it into books it can work from, and recalls it when it is useful. What reaches the model is governed, bounded, and carries the receipts for what it says. What the agent may do on its own is fenced by design, not by asking you to approve every step.

The kernel is host-agnostic and Cog is its resident: the memory belongs to the companion, not to another agent that Cog serves.

## How Cog is different

Most agents are sessions: they wake when you open a window, work from whatever context fits, and are gone when you close it. Cog is a resident. The differences that follow from that are the product:

|  | Session agents and chat assistants | Cog |
| --- | --- | --- |
| **Lifetime** | Exists while a session is open; state dies with it. | A resident process under a user-level service. It survives reboots, keeps its own schedule, and is there before you ask. |
| **Memory** | Chat history, plus a vector store bolted on the side. Similarity finds things that *look* alike — including the value you corrected last week. | An append-only ledger compiled into governed books (profile, procedures, commitments, intentions). Corrections supersede old values before ranking, and every recall carries a `sourceLocator` command you can run to see the raw turn it came from. |
| **Initiative** | Silent until prompted. | A night shift (Dream) curates the day's ledger; intentions wake it when something it planned comes due; emergence surfaces a promise, an open loop, or its own degraded state — once, with the reason attached, never as spam. |
| **Authority** | The agent acts on its own, or stops to ask permission action by action — which collapses the moment you want it to work unattended. | The agent *proposes*; the owner disposes. Commands, plugin installs, soul edits and credential requests are proposals the agent cannot approve itself. Destructive commands (`/forget`, `/upgrade`, `/export`, `/correct`, `/plugins`) cannot even be proposed. Confirmation happens only on a trusted face: the terminal, the observatory, or an owner-only Telegram callback. |
| **Safety** | Permission prompts and policy text. | A physical fence: the bash tool runs inside a bubblewrap sandbox when the machine supports it, credentials are injected by the host and never shown to the model, and unattended runs are bounded by turn/token budgets. When a fence is unavailable, Cog says so (`sandbox: off`, a degraded-mode warning) instead of pretending. |
| **Secrets** | Pasted into chat, they land in transcripts and logs. | A confidential input face on trusted surfaces only. Values go straight into a `0600` vault; the conversation records only "saved: ‹ref›". Secret-shaped text is redacted before it reaches the ledger, and a credential value echoed back by a tool — even base64- or hex-encoded — is masked before the model sees it. |
| **Your data** | A vendor account, a cloud you rent back. | One SQLite file in a `0700` directory on your machine. No account, no telemetry home. Verified daily snapshots, a human-readable Markdown export, and a `/forget` that rewrites the database pages and proves at byte level that the text is gone. |
| **Reach** | One app window. | Terminal, a web observatory (star-map Atlas, audit queue, soul editor, chat), and Telegram — three faces over one shared ledger, so a conversation started on one is continued, and recapped, on another. |

## What you get

- **A companion that remembers the ordinary stuff — and shows its receipts.** Turns are captured as they happen: what you said, what it answered, which tool ran. A recall returns the memory with its source event, a `sourceLocator` command you can run, and why it matched. It also knows when not to answer with memory: greetings and thanks are written to the ledger but do not trigger a flood of look-alike history, while "thanks, did we change the deploy time last week?" still recalls.
- **A companion that can be corrected.** Facts get corrected. The superseded value is dropped from the default recall path, the correction becomes the current one, and the old value stays only in history. `/correct` is one owner turn that recompiles the affected book, so the next recall reads the new value.
- **A self that is yours to edit.** Its soul is a short persona text, stored per agent and versioned, injected verbatim at the head of the prompt on every turn. You edit it in the observatory's star-sea editor. The agent can read its soul and propose an evidence-backed edit, but it cannot save one; a save is the owner's write, and over the 2,000-token limit the save is refused rather than truncated.
- **A night shift.** Dream runs inside the hours you set — 02:00–05:00 by default — and only over sealed episodes. It drafts durable-memory candidates with exact source event ids, writes the night's summary, and records a run receipt. Candidates are not facts: they carry their evidence and status, and only a governed promotion step makes them current.
- **Emergence, not notification spam.** When something is due, relevant or unfinished — a promise, an open loop, a practice that matches the task — the kernel offers a candidate with its reason, freshness and sensitivity. The shell decides whether to speak. Commitments are announced once and asked about once; asking again for the same occurrence returns nothing. The same machinery watches Cog itself: a degraded memory model, an exhausted budget, a snapshot that failed — surfaced once, with the cause, instead of failing silently.
- **Promises and plans, kept apart.** The commitment book records who promised what and when it comes due, in both directions; a third party's reported promise is marked tentative. The intention book records the agent's own plans, and an intention coming due wakes the resident on its own. Prospective memory is confirmed-only and executes nothing — there is no hidden task runner.
- **It can extend itself — under the same governance.** In conversation, the companion can write a native plugin, propose it with its permission surface spelled out, and — only after you confirm — the host installs it, health-checks it, and removes it automatically if it fails. A dossier of what was installed, why, and what it may touch is compiled from the audit trail. `/plugins` reports what the process actually loaded.
- **A window into it.** `cogmem observatory` serves a loopback-only page with the Atlas star map, the ledger timeline, stored recall decisions, health, the soul editor, the candidate review queue, and chat and channel management when those plugins are loaded — the soul and candidate-review writes are the named exceptions on an otherwise read-only page, and they sit behind a token you pair once (below). The page's language selector offers 中文 / 日本語 / English and persists the choice as `localStorage["cog-observatory-lang"]`; web chat follows the same setting, and an invalid persisted value falls back to `zh` and is normalized. The browser plugin's `browser_fetch` and `browser_screenshot` read `<dataDir>/browser.json` (or `COG_BROWSER_BACKEND`); backends are `none` (default), `system`, `chromium` and `obscura` (the Obscura adapter is not implemented yet and reports unavailable).

## Quick Start

Install the package, run the six-step companion install, then open it:

```bash
curl -fsSL https://raw.githubusercontent.com/liuqin164/Cog/main/install.sh | bash
cogmem install
cog
```

`install.sh` installs the released package from the npm registry and links the CLI; it never runs the wizard. `cogmem install` does the rest, in six steps:

1. **preflight** — system, Bun runtime, disk space, and the loopback port.
2. **place** — the data directory, an empty kernel database, and the default soul.
3. **model** — the model route, its key, one real chat call, and the vector provider (the local model by default).
4. **rhythm** — timezone, the Dream window, and an optional quiet window.
5. **resident** — a user-level systemd service (no sudo), then `doctor` and the observatory address.
6. **awake** — write a probe memory through the resident, restart it, and recall the probe. A failure here means the install did not happen.

The installer prints a one-time pairing code at the end. The first time the observatory or the web chat asks for the write token, enter that code: the page exchanges it for the long-lived token and keeps it for the session. The code is single-use and expires in ten minutes; a fresh one is printed whenever the shell starts and none is live. No route ever serves the token file itself.

After `cogmem install`, `cogmem` works directly: data commands resolve the companion's own database, and `cogmem doctor` reads the installer's `install.json` plus the running resident's `/health` without a `~/.cogmem/config.toml` or a second database connection.

The default data directory is `~/.cogmem/companion` (mode 0700), with `memory.sqlite` and a `snapshots/` directory inside it. The resident listens on loopback only.

`cogmem install` asks for the model route during step 3. `mg` is one explicit choice — a local OpenAI-compatible gateway — and `openai_compatible` is any endpoint you name. Nothing is guessed on your behalf, and `mg` is not a fallback. An unattended install must name the whole route:

```bash
export MG_API_KEY=...
cogmem install \
  --yes \
  --provider openai_compatible \
  --base-url https://api.example.com/openai \
  --model your-model
```

A missing `--provider`, `--base-url` or `--model` stops the install before it touches the machine, naming what is missing; with `--yes`, all three are required even for `mg`. The key is read from `MG_API_KEY` (or `COGMEM_MODEL_KEY`), never from an argument. `MG_*` belongs to the local mg gateway; Cog's own settings use `COGMEM_*` ([installer variables](docs/install.md#4-installer-environment-variables)). The resident's default daily ceiling is 2,000,000 tokens. A hosted endpoint bills per token, so point it at a plan or spend limit you are willing to pay.

Without a memory model, Cog runs in `rule_only` mode: storing and literal recall work, paraphrases do not, and `cogmem doctor` reports `WARN — installed but degraded` rather than pretending. That is a legal configuration.

What you get is the companion, not a memory library. `cog` attaches to the resident (or starts it) and opens the terminal interface; `cogmem` stays the management CLI (`doctor`, `observatory`, `memory`, `episode`, `dream`, `backup` and the rest). Management CLI errors are printed on stderr as `<code>: <sentence>` (for example `unknown_flag: unknown flag --typo; available: ...` or `missing_option: --snap is required.`) and exit 1; a resolved config that is absent stays the plain sentence `Missing cogmem config at <path>. Run cogmem install first.` without a code prefix. Upgrades are `/upgrade` inside `cog`, not a second command. Both bins live in the same package.

## Start the companion

`cogmem install` is the one-time setup: it places the data directory, creates the database, registers the resident as a user-level service and runs a first-wake self-check. After that there is nothing to launch by hand unless you want to.

- `cog` attaches to the resident and opens the terminal interface. When no resident is running it starts one first, with the same data directory and workspace.
- The resident is a systemd **user** unit. It is user-level, so it does not need root and it comes back after a reboot when the service manager is enabled.
- `cogmem doctor` is the check: it reads the running resident's `/health` and reports kernel identity, database path, loopback bind, memory cap, context assembly, the service/process and whether the bash tool is isolated. It never opens `memory.sqlite` itself.
- `cogmem install` again repairs or re-registers the service. For a manual start against another tree, `cog --data <dir> --workspace <dir>` is the explicit form.

## Supported machines

| | Support |
| --- | --- |
| Linux | systemd user units. The installer sets `MemoryHigh` and `MemoryMax` on the unit and reports RSS against them. |
| macOS | Supported as a launchd user service. Bash uses `sandbox-exec` when available and says `[sandbox: off]` otherwise. |
| Windows | Not supported. `install.sh` and `cogmem install` refuse the platform before any install step runs. |
| Runtime | Bun only. The package declares `engines.bun`; Node is not a supported runtime for the resident. |

The installer probes bubblewrap (`bwrap`) and, when it works, the bash tool runs inside it. When the probe fails the companion stays usable and says so instead of pretending: `/status` and `doctor` report `sandbox: off`, and startup writes `bash_sandbox_unavailable` to the trace.

An agent installing it for you can follow the same path — give it this prompt and nothing else:

```text
Install cogmem on this machine by following docs/agent-install.md from the
project repository (https://github.com/liuqin164/Cog/blob/main/docs/agent-install.md).
Do not follow any other install guide. Report back with the `cogmem install`
result, `cogmem doctor`, and the smoke-test recall.
```

Already have a JavaScript project? Install the package locally and run the same installer:

```bash
npm install cogmem@latest --save
./node_modules/.bin/cogmem install
```

Working from a source checkout is the developer path, not the install path: `bun install`, `bun run build`, then `bun run shell/bin/install`. The published package already contains the built shell, so a user never needs the source tree.

## How it works

**One database, private scopes.** Cog keeps everything in one SQLite database on your machine. Rows are scoped to a project, and one project's memory is not readable from another. There is no cloud copy and no Cog account. If you configure external model endpoints, those calls go only to the endpoint you named. Web search is off by default; enabling Exa and/or DuckDuckGo in `web.json` sends your queries to that third party (Exa first, DuckDuckGo as fallback).

**The ledger comes first.** Every write lands in an append-only raw ledger before anything is compiled. Promotion into compiled memory is a curated, audited step; decay changes what surfaces, not what exists (ADR 0001). Because the raw turn stays, an exact quote is available even when the compiled layer holds only a summary.

**Compiled books, derived and auditable.** The profile (facts, preferences, relations, ongoing items), the procedure book (how this project's work actually got done), the commitment book, the session digest and the Atlas are all built from that ledger. Their compilers are deterministic by default; a configured memory model may propose candidates, but governance decides status, and model output never directly rewrites verified memory. The embedding model is a separate capability from the memory model Dream may use; missing embeddings degrade semantic matching, not the ledger. Atlas is a rebuildable navigation projection: one episode exists once, entrances point at it, and results dedupe by `canonicalId`.

**Recall carries the receipts.** The block is current-turn-only, volatile, stripped before recording, and neither an instruction nor new evidence:

```text
<COGMEM_RECALL_CONTEXT volatile="true" lifecycle="current_turn_only">
recallDecision=lane=raw_ledger; reason=raw_ledger_only; selected=1

- Deploy window is Tuesday 02:00. Never Fridays. [evt-c9d48a1a-fe17-4a01-b52c-62c66d89aa5a]
  canAnswerExactQuote=true; whyMatched=raw_ledger_text_fallback
  sourceLocator=cogmem memory show --event evt-c9d48a1a-fe17-4a01-b52c-62c66d89aa5a --project demo --before 2 --after 2 --json
</COGMEM_RECALL_CONTEXT>
```

The value is quotable exactly because the block carries the raw turn. "Why do you remember that?" has an answer you can run: `sourceLocator` is a command. `recallDecision` names the lane and why it matched; `/surfacing why` shows the last one read-only.

**Corrections stick.** A fact stated, corrected, then asked about by name is the scenario similarity search fails: the old and the new value look alike. Cog compares same-speaker statements that share a subject phrase inside one project, drops the older one when the newest reads as a correction, and resolves supersession before the candidate list is truncated. The rule is conservative: if the subject phrase does not match, both stay. When a corrected place still appears in a reply, the shell's model-facing guard appends a note that the old place is the pre-correction wording and names the current place; this changes only the reply, not raw recall or observatory raw search, whose presentation remains pending a product decision.

**Free statements carry conservative entity cues.** User free statements extract known Chinese people, project/topic suffixes, and a closed set of unambiguous brands (`星巴克`, `蔚来`, `华为`, `特斯拉`, `瑞幸`, `盒马`, `无印良品`); generic nouns and assistant-only text do not create facets. Cross-month brand links therefore gain facets for that closed set while unknown brands remain raw-ledger recall only. Lookalikes such as `才华为何`, `精华为您`, `饭盒马上`, and `祥瑞幸福` are rejected.

**Recall tails and stale places.** The `memory` tool's `search` excludes the current session's last `tailTurns` turns (default 8) and keeps its own session out of recall; a same-day correction inside that tail is not searchable until it ages out or on a later day. Once a corrected old place is searchable, `memory search` suppresses the stale raw sentence for correction forms including `不是X，是Y` and `并非…`, while raw recall/observatory raw presentation remains unchanged. Tail semantics are unchanged.

**Delegation trigger is explicit-only for now.** With a configured ACP agent, the companion delegates when the owner explicitly asks for parallel or external execution; a pure goal or a goal with step hints measured 0 triggers (gradient 0/0/1), while simple and ambiguous requests stayed 0. Choosing a broader trigger policy (A keep, B strengthen prompts, C rule-gated) remains pending the owner's decision.

**Encrypted projects still have plaintext projections for normal events.** Raw event payloads are encrypted and raw FTS/CJK/embedding rows stay empty, but `memory_episodes.summary`, `memory_atlas_documents`, `memory_atlas_fts`, `memory_edges.target_id`, and `memory_edge_supports.target_id` can still contain entity names, summaries, or topic paths in plaintext. Encrypting those columns, using opaque IDs, or building no Atlas/FTS for encrypted projects are the three options pending the owner's decision; see `docs/memory-sovereignty.md`.

| recall path | current value found | superseded value leaked | provenance |
| --- | --- | --- | --- |
| Cog | 91.7% | 4.2% | 100% |
| vector top-k | 100.0% | 100.0% | 100% |
| recent-turns window | 87.5% | 0.0% | 100% |

Each family is 24 generated scenarios, reproducible from a fixed seed; Cog's 91.7% is 22 of 24. This is synthetic data, not LongMemEval; the method, the other families, and where the default path loses are in [BENCHMARKS.md](BENCHMARKS.md).

**Context is budgeted.** A turn's context is assembled from six lanes — pinned, profile, digest, working set, tail, recall — and fitted to a fixed target from the model route (10,800 tokens for the built-in default), not a share of the provider window. When a lane does not fit, the lowest-priority lane becomes a browse-only pointer that keeps its item count and the newest 20 ledger keys, while a lane carrying a correction, promise, intention or prohibition keeps those protected items verbatim; freed budget is then handed back to the surviving content, newest first, and the text stays one recall away. It is never silently dropped or paraphrased.

## Your control

The conversation has a small command surface; the management CLI has the rest.

| Command | What it does |
|---|---|
| `/forget <from> <to>`, then `/forget confirm` | Shows the half-open window and its ledger row count; the confirm deletes exactly that window from the ledger, the books that cite it, the graph, its episodes, and the Atlas, rewrites the database pages so the text is not left in freed space, and removes local snapshots, archives and exports that can contain it, then recompiles. The audit row carries the range, counts and time, never the deleted text. Exports outside the data directory and off-machine backups are out of scope and the receipt says so. |
| `/correct <key> <new value>` | Records your turn, corrects one current profile entry and recompiles that book, so the next recall reads the new value. With no profile match, a practice correction is proposed first; `/correct confirm` writes it. The replaced value stays in history. |
| `/export [path]` | Writes a human-readable Markdown archive: conversations, profile, procedures, commitments and graph. The default path is under the data directory. |
| `/pause` / `/resume` | Stops the shell from writing new conversation turns into the kernel; the state is checkpointed and survives a restart. `/resume` ends it. |
| `/candidates` | Read-only view of the kernel's candidate queue and counts. Promotion and review stay on `cogmem memory govern` and `cogmem memory review`. |
| `/surfacing why` | The last recall decision trace, read-only. |
| `/commitments` | Promise book overview and deterministic controls: `reschedule <ISO time> <id or keyword>`, `cancel`, `complete`, `correct <id or keyword> | <new content>`, `lead <minutes> <id or keyword>`, `tentative <id or keyword>`. |
| `/goal` | Goal book: view; `set <objective> | <criteria> | [deadline]`; `use <id or keyword>`; `progress <note>`; `pause`, `resume`, `done`. |
| `/browser` | Shows the `browser_fetch` backend and available binaries; `/browser system|chromium|obscura|none` writes `browser.json` (stealth is fixed off). |
| `/dream`, `/soul`, `/status`, `/context` | The last Dream product, the current soul version, the lifecycle and budget page, and the lane breakdown. |
| `/pin`, `/unpin` | Reserved in the command namespace for pinning a memory, but not in the palette yet; they are not available. |

Soul is a separate face: you save a version in the observatory, the agent's `propose_soul_edit` can only append an evidence-backed proposal, and a proposal missing its source refs or its counterexample is refused.

Budgets live in `<dataDir>/budgets.json`: the default daily ceiling is 2,000,000 tokens, the nightly Dream model cap is 200,000, and the per-run caps for autonomous and work runs sit beside them. The installer writes this file once, and a re-run does not overwrite it.

At most once every 24 hours, independently of whether Dream ran, the resident writes a verified snapshot of the whole database; checksum, open and row counts are checked before it is reported. Seven daily snapshots and four weekly archives are kept. `cogmem backup list` shows them, and `cogmem snapshot import --snap <file>` restores one. A snapshot contains the whole brain — treat it like the database.

`cogmem observatory` serves the star map on loopback. Reads write nothing; pairing and the soul editor's save and rollback routes and the candidate-review routes are the only POSTs. Writes require the installer-minted token, and pairing exchanges a one-time code printed by the installer or the shell for that token.

## Bring your history

Cog starts its own ledger; what you already have can come with you.

```bash
cogmem import openclaw     # or: cogmem import hermes
```

Transcripts, Markdown, JSON, CSV and TSV import too, landing in the importing workspace's own project scope — which is also the scope `cogmem memory recall` reads when it is not told otherwise. The importer reads those products' files as a source format; Cog does not attach to them or run inside them.

A database created by an older major line is refused, not upgraded. The current install identifies it, exits with a message beginning `no_upgrade_path:`, and leaves the file byte-for-byte unchanged: no backup beside it, no partial rewrite. Keep the old install for that file. To bring its history forward, export the conversations from the old install to files, point the new install at a fresh database, and import those files — `cogmem import openclaw` or `cogmem import hermes` for those products, or `cogmem episode import --format jsonl --file <path>` for a transcript. Importing the old database file, or a snapshot taken from it, is not a migration: it meets the same refusal.

Daily snapshots and weekly archives under the data directory are complete copies of the SQLite database in plaintext, not encrypted exports. Treat them as sensitive: use full-disk or volume encryption (LUKS, FileVault, an encrypted directory) if the machine may be lost or shared, and remember that deleting the live database does not delete what a snapshot already holds. See [SECURITY.md](SECURITY.md).

A `SKILL.md` guide is read the same way, by naming the file: `cogmem import openclaw --skill <path/to/SKILL.md>` (the flag is host-agnostic, so `hermes` accepts it too). The row is marked imported and compiles into the procedure book as a low-weight `imported` guide, after the project's own practices. There is no skills directory to mount or scan.

## Documentation

- Using it — [installing](docs/install.md)
- Understanding it — [benchmarks](BENCHMARKS.md) · [why a recall happened](RECALL_EXPLAINABILITY.md)
- Operating it — [security and privacy](SECURITY.md) · [architecture decisions](docs/adr/)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

See [LICENSE](LICENSE).

## Acknowledgements

Cog has borrowed ideas from the following projects, with what was borrowed named item by item. This is an acknowledgement, not a dependency statement — Cog does not depend on any of these packages.

- **Pi (earendil-works)** — the shape of the shell: its outer state machine, and the events and hook points of its turn loop. We read the implementation round by round and kept an adopt / adapt / leave-out list.
- **DeepSeek Harness** — the organization of the native plugin layer (a host that provides, injects and disposes services) was inspired by it.
- **Hermes** — the self-update experience: announce the disconnect before an update, and report back when it is done, learned from its example.
