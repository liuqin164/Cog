# Memory observatory

A page for looking at a corpus: a 3D star map of the Memory Atlas, the ledger's shape over time, the
recall decisions that were stored, the owner's soul editor, and candidate review. `cogmem observatory`
serves it on `/observatory/` from its own loopback process — the resident the update stops and starts.
The read path is zero-write; the soul editor's two `POST` routes and the candidate review `POST`
routes are its deliberate write exceptions (#194, #473).

```bash
cogmem observatory
# cogmem memory observatory (read-only; soul and candidate review are the writes) on http://127.0.0.1:7337/observatory/
```

## The constraints, and where each one is enforced

| Constraint | Where it lives |
|---|---|
| The read path never writes | `openObservatoryDatabase` in `src/observatory/HttpServer.ts` opens a read-only connection; SQLite refuses a write on it. A `:memory:` or `file:`-URI database gets no page at all rather than being handed the kernel's writable handle. `__tests__/observatory.unit.test.ts` hashes the file and its WAL across a full GET/HEAD traversal and reads the observatory's own SQL for write statements. |
| Loopback only, with no option to change it | `isLoopbackAddress` in `src/observatory/routes.ts`, checked on the socket address of every request, and the URL the process prints always names `127.0.0.1`. The page's process binds loopback (`127.0.0.1`) and every request whose socket address is not loopback is refused. |
| No rebinding, no cross-site writes | Every route (reads included) requires `Host` to be `127.0.0.1`, `localhost` or `::1`, any port; a rebinding name is `403`. Writes additionally require `content-type: application/json` (a preflight) and a same-page or absent `Origin`. Soul and candidate writes require `x-observatory-token` matching `<dataDir>/observatory-token` (0600, minted once by the installer). Comparison is constant-time. An install without the file refuses writes with `observatory_write_token_unavailable`. Since #308 there is no GET that reads the token: the owner exchanges a host-printed pairing code once, or pastes the 0600 file's value in any additional tab. The pairing code is 8 lowercase hex characters, expires after 10 minutes, burns after 5 failures, and is replaced whenever the installer or shell mints one. |
| Reads, plus the owner's governance writes | `createObservatoryRoutes` answers `GET`/`HEAD` everywhere and `POST` on `/observatory/pair`, `/observatory/soul`, `/observatory/soul/rollback`, `/observatory/candidates/:id/{promote,reject,defer}` and `/observatory/candidates/batch`; every other verb is `405` with an `Allow` header. The soul routes call the kernel's owner-only save/rollback; the candidate routes call `CandidateReviewService`, the same service `cogmem memory review` uses. `/observatory/events` is `GET`-only (`HEAD` there is `405`, since a stream has no body to omit). |
| The event stream writes nothing either | `GET /observatory/events` reads the kernel's in-process stream and opens no database connection at all; `__tests__/observatory-events.integration.test.ts` hashes the file across a stream round trip. |
| Live and demo never mix | Demo mode is a single explicit entry (`?demo=1`), loads `web/demo.json`, never calls the API, and marks every page with a fictional badge and no watermark. |

The page cannot run `explain` on demand in this version. That path can write a trace row, and the
observatory reads stored traces instead (`GET /observatory/recalls`) — written by the default recall
lane, see [Recall decisions](#recall-decisions-and-who-writes-them).

## Shell and UI slots

`/observatory/` is the one application shell: a 268px sidebar, the main view, and a 330px companion
inspector. The observatory owns the frame, the star map, the classification audit, and the soul
editor. The chat view is not a second page: the `builtin:web-channel` plugin contributes a slot
(`id`, label, script, stylesheet) through the host's UI contribution registry, and the shell injects
that nav item and view only while the plugin is loaded. `/channel/web/` redirects to
`/observatory/#chat`; unloading the plugin removes the chat view and its routes, leaving the other
views untouched. The companion name is read from `install.json` (`companionName`) and rendered by
the shell and the chat view; the avatar label is the first letter of an English name or up to two
Chinese characters.

## Endpoints

All under `/observatory`, all loopback. `GET`/`HEAD` everywhere except the pairing, soul and candidate `POST` routes.
`project=` defaults to the project with the most events; `agent=` defaults to the merged view for
the read views, and is required for `/soul`.

| Endpoint | Answer |
|---|---|
| `/observatory/snapshot?project=&agent=` | Nodes with coordinates, six-role class, degree, `status` and `evidenceTotal`; the frame/graph edges whose endpoints are both in view; per-type, per-relation and per-role counts; the time histogram; the agent roster; `source`, `generatedAt`, `watermark`. The four governed layers are read from their own stores in the same pass: `beliefs` (rule/soul), current `soul_versions` (soul), and the commitment and intention books (promise/intent). `topicPath` is not repeated per node: the arm is its disclosed form. In a single-agent view the type and role counts and the arms describe that view, while `nodesTotal` stays the project's own count |
| `/observatory/node/:id?project=&agent=` | One node, its evidence locators (with the exact `cogmem memory show …` drilldown), and its one-hop neighbours. `404` when the node is outside the selected agent's view |
| `/observatory/timeline?project=&agent=&from=&to=` | Events per day × event type |
| `/observatory/recalls?project=&agent=&limit=` | Stored recall decisions, one per task. `available: false` when the database has no `trace_events` table — the honest answer, and not an error |
| `/observatory/recalls/:recallId` | One decision's full payload and its parent chain. `404` when the id is outside the selected agent's view — the list is scope-filtered, so the detail has to be too |
| `/observatory/events?project=&agent=&topic=&types=&since=` | Server-sent events from the kernel's memory event stream, `GET` only and no database connection behind it. The contract — envelope, cursor, filters, error codes — is [docs/events.md](events.md); `409`/`400` carry the same typed error the in-process subscription raises |
| `/observatory/health?project=` | The last persisted health report, Dream/compile/budget/anomaly readings, snapshot verification, and the surfacing gate's windowed counts with its current priors (#239). The surfacing block reads feedback rows from this database and the shell's `shell-events.jsonl` (+ `.1`), scoped to the selected project; it writes neither |
| `/observatory/soul?agent=` | The selected agent's current soul version, version history, latest agent proposal and audit rows. `agent` is required; there is no merged soul view |
| `POST /observatory/pair` | Exchange an unexpired, unused pairing code for the write token. Body `{ code }`; the code is burned before the response, and missing, expired, used or wrong codes all get the same `403` |
| `POST /observatory/soul` | The owner saves a new version. Body `{ agentId, content, reason? }`; the route supplies `actor: 'user'`. Requires the write token and a JSON body |
| `POST /observatory/soul/rollback` | The owner appends a new version with an older version's content. Body `{ agentId, version, reason? }`. Same write locks as the save |
| `/observatory/candidates?project=&limit=` | The `needs_confirmation` queue for the selected project, with each candidate's content, confidence, `reviewAfter`, `expiresAt` and `contentHash`; the nearest expiry comes first |
| `POST /observatory/candidates/:id/promote` | Approve one candidate. Body `{ projectId, contentHash, reason? }`. The click is recorded as user confirmation, then `CandidateReviewService` promotes it |
| `POST /observatory/candidates/:id/reject` | Reject one candidate. Body `{ projectId, contentHash, reason? }` |
| `POST /observatory/candidates/:id/defer` | Defer one candidate. Body `{ projectId, contentHash, reviewAfter, reason? }`; `reviewAfter` must be a future epoch millisecond |
| `POST /observatory/candidates/batch` | Review up to 20 candidates with one action. Body `{ projectId, action, items: [{ candidateId, contentHash }], confirm: true, reviewAfter?, reason? }`; without `confirm: true` nothing runs |

Bodies are gzipped when the client asks. `watermark` is `max(global_seq)`; the aggregation is cached in
process memory per `(project, watermark, max(updated_at))` and recomputed when either moves.

## Soul editor

The Soul tab edits one agent's soul. It reads `GET /observatory/soul`, shows the live token estimate
beside the text area, and writes only when the owner presses save or rollback. The kernel's
`soul_versions` table is append-only: a save adds a version with `supersedes`, a rollback copies an
older version into a new row, and both land a `governance_audit_log` row. An agent's proposal is
shown above the editor; it is a draft, not a version, and the agent has no save face. The full
contract is [docs/soul-storage.md](soul-storage.md).

Soul writes use the token from `<dataDir>/observatory-token`. The page pairs with the code printed
by the installer or the shell's startup output, or the owner pastes the token file's value. It keeps
the token in `sessionStorage` and sends it as `x-observatory-token`; there is no route that reads
the file for the page (#308).

## Candidate review

The classification audit shows the `needs_confirmation` queue with its nearest-expiry candidate
first. The owner can promote, reject or defer one row, or select up to 20 rows and run one action
after a second confirmation. Every request carries the `contentHash` the page displayed; the server
refuses a hash that no longer matches the candidate, so a stale page cannot approve content it did
not show (#473). Promote, reject and defer all land in `CandidateReviewService` and write a
`deep_write_candidate_reviews` row with `surface = 'observatory'`; promote also appends the owner's
click as a user confirmation event.

The revised zero-write proof is the same fingerprint method, applied to the whole read path plus the
soul and candidate `GET`s: hash the database file and `-wal` before and after a full `GET`/`HEAD`
traversal, then prove the soul and candidate `POST`s move the fingerprint and write an audit row.
Every other `POST` must still answer `405`.

Measured on the 20,343-event corpus (14,271 nodes, 17,596 edges): the snapshot is 3,355,038 bytes of
JSON, 826,039 gzipped, 504 ms cold and 83 ms from cache.

## What the star map encodes

Three things, and nothing else:

- **cluster** — a fixed-iteration force layout seeded by a hash scatter
  (`src/observatory/GalaxyLayout.ts`): the arm still gives each node a deterministic starting region,
  then `PART_OF_PROJECT`, `ABOUT_TOPIC`, `HAS_EVIDENCE`, `OCCURRED_*` and the other frame/graph edges
  pull related memories together. The same database opens onto the same galaxy, and the force pass is
  capped at 2,500 nodes so a large corpus keeps the arm seed rather than a multi-second layout.
- **colour** — six roles: 规矩 (`policy`/`constraint`/`prohibition`/…), 灵魂 (`belief`/`identity`/`persona`/…),
  承诺 (`commitment`/`promise`/…), 意图 (`intention`/`plan`/`goal`/…), 经历 (episode/action/cluster/
  raw_event/…) and 普通 (everything else, including profile and procedure when they have no stronger
  class). The legend counts are the view's own.
- **the four governed layers** — 规矩 and 灵魂 come from the belief rows plus each agent's current
  `soul_versions` row; 承诺 and 意图 come from the commitment and intention books. They are read-only
  joins into the same snapshot, so the atlas projection is untouched and no node is written for them.
- **size** — incident edge count, `support` and `activation`.

Edges are the `memory_edges` rows whose two endpoints are both in the snapshot, so the page draws the
same relations the Atlas reads; `counts.edgesTotal` remains the ledger's own count so the difference
is visible when a node is outside the view. The detail panel shows the node summary and each evidence
row's original excerpt with its `cogmem memory show …` locator.

Interaction is read-only: drag rotates, wheel/pinch zooms, and panning walks the map. Hovering names
a node; selecting one moves the camera to it, lights only that node, its neighbours and their edges,
and dims the rest; the six legend buttons dim a role without hiding it. The idle rotation stops on
the first drag and while a node is selected.

If WebGL cannot be created, the same snapshot is drawn by a Canvas 2D renderer: the force positions
are flattened to `x/z`, drag pans, wheel/pinch zooms, hover and selection keep the same panel. It is
a real renderer, not a blank-state message.

**LOD.** `L0` is `project`/`topic`/`cluster`, `L1` everything aggregated, `L2` `raw_event`/`event`.
Each layer is one `Points` object with its own fade uniform, which is 3 draw calls for the map plus the
edge mesh, the selected-node edge mesh, the selection ring, the dust and the three nebula sprites.
Rendering is built for ~20,000 points.

Zoom brings the layers in, not a checkbox: `L1` fades in as the camera closes to 520 units and is fully
on by 330, `L2` between 300 and 150. The three buttons set a ceiling on top of that, and the legend
prints which layers are currently drawn. On a phone-sized viewport `L2` never fades in, the sprite size
is halved, and `L1` keeps the 3,000 most activated nodes — the legend says how many were left out.

**Truncation.** The snapshot keeps at most 20,000 nodes, ordering `L0`, then `L1`, then `L2` by
activation, support and time. When anything is dropped, the response carries a `truncation` object and
the page prints it in the corner: no silent caps.

Two numbers differ from the research note, on purpose, because the measurement moved them:

- the note capped `L2` at 5,000 and sent anything past ~5,000 nodes to viewport pagination. The
  20,343-event corpus has 14,271 nodes in total, and the note's own budget says 20,000 nodes fit in one
  fetch — measured at 826 KB gzipped. So one fetch, one cap of 20,000, one truncation marker; the
  pagination path is not built until a corpus needs it.
- the note allowed ~400 edges for a selected node's neighbourhood. The detail panel shows the atlas
  service's own bounded first hop (30), because that is the answer every other surface prints and a
  second budget here would be a second opinion.

**Mobile.** `prefers-reduced-motion` or a viewport at or under 900 px turns off the background dust and
the idle rotation, halves the device pixel ratio ceiling and the sprite size, drops `L2`, caps `L1` at
3,000 nodes, and renders on demand instead of every frame. The 2D fallback follows the same caps and
adds pointer-drag panning plus two-finger pinch zoom; the legend shrinks so it does not cover the
cloud.

## Agent scope

The roster is the identities the ledger names (`metadata.sourceAgent` and `agent:` tags) plus the family
roster's own agents. Two departures from the note's wording, both measured:

- `actor_id` is not one of them: it holds a turn's role (`user`, `assistant`) on every row of the real
  corpus, and offering it as a view produced labels that selected nothing.
- Atlas documents are not read for names either: measured, 0 of 14,271 carry a `sourceAgent` in their
  `metadata_json`, and `metadata.sourceAgent` is the field the scope rule itself reads. If a projector
  ever stamps an owner on a document, the roster should read it.

Selecting an identity filters the same way the recall lanes do (#143 route 1) — the predicates are the
same functions, in `src/agent/AgentScopeRules.ts`:

- the agent's own records (`source_id` or an `agent:` tag naming it),
- imported material (`metadata.imported`), which is project-public by design,
- records that name no agent at all.

The composition is one function, `eventsVisibleToAgent`, beside the predicates; the recall lanes and
this page both call it, deriving their chain from their own shape. A node's chain is bounded the way
the atlas service bounds its evidence (8 anchors, then 16 source refs each), and an anchor whose event
the database no longer has contributes nothing. Both bounds can only hide an owner, never invent one.

All three pages share the scope. A node outside the selected view is absent from the map and `404` from
the detail endpoint — not served with a warning.

The scope is applied to the whole project before the star map's node budget (#204). A node that is
outside the project's most-activated top 20k but visible to the selected agent is still on that
agent's map, and `truncation` plus the roster's per-agent `nodes` count describe that view's own
caliber rather than borrowing the project's truncation.

The recall detail's parent chain is one traversal, `TraceStore.getDecisionChain` (#206). The page
supplies the 32-hop display bound and reports `chainTruncated` when it cut an ancestor;
`TraceQuery.decisionChain` omits the bound and returns the whole chain. The observatory's connection
is read-only, so the store it constructs is `TraceStore.readOnly` — no schema initialization and no
writes.

## Vendoring three.js

`web/three.bundle.js` is `three@0.187.0` plus `examples/jsm/controls/OrbitControls.js`, bundled into one
minified browser-ESM file and committed. No CDN, no network at runtime, no npm dependency:
775,476 bytes (196,756 gzipped), MIT, with the upstream licence text beside it in `web/three.LICENSE`.

To regenerate it:

```bash
mkdir -p /tmp/threevend && cd /tmp/threevend
curl -s -o three.tgz "$(curl -s https://registry.npmjs.org/three/0.187.0 \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["dist"]["tarball"])')"
tar xzf three.tgz
mkdir -p node_modules && cp -r package node_modules/three
printf "export * from 'three';\nexport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\n" > entry.js
bun build entry.js --outfile=three.bundle.js --target=browser --format=esm --minify
```

Then re-add the `/*! … */` header, copy it to `src/observatory/web/three.bundle.js`, and copy
`package/LICENSE` to `web/three.LICENSE`. `bun run build` copies the whole `web/` directory into
`dist/observatory/web`, and `package.json` ships it.

## Recall decisions, and who writes them

The recall page reads decisions that a real recall already stored (#187). The producer is the default
lane itself: `KernelAgentMemoryBackend.recall()` is where the CLI,
explain's re-run all arrive, so one row is written there per recall rather than at
each call site. `RecallDecisionTrace` owns the payload, and it carries ids, reasons and the lane:
the question, the lane that answered, why, the ids the recall returned, and the ids each gate
withheld with the reason it withheld them. An item's text is never in a row — a secret-marked turn is
withheld from every lane (#142, #177, #178), and this is the surface an operator audits those lanes
with, so it must not become the leak the lanes closed.

Two consequences worth stating rather than discovering:

- `explain` re-runs the default lane, so an explain is a recall and it records one. The *page* still
  never runs `explain`: it reads stored rows, which is what keeps its connection read-only.
- The table is created on the first recall rather than when the kernel opens. The 4.0 baseline schema
  is pinned object-for-object against the installer's own output, and this table is not the
  installer's; it appears when there is a decision to record. Until then `available: false` is the
  honest answer to "has anything recalled here".
- Recall keeps its read-only contract. The row is audit telemetry, the same shape as the activation a
  recall pack touches or an explicit Atlas touch records. Nothing a later recall can read is written.

**Retention.** `trace_events` is append-only, so `RECALL_TRACE_MAX_ROWS` (5,000 rows, newest win)
bounds it: the writer sweeps with one `DELETE` per 256 appends, and the sweep target sits one interval
below the ceiling so the table cannot pass it.

**Cost.** Measured on the 20,343-event corpus: recall median 209.84 ms before the write existed and
205.35 ms after (25 samples each, same script, fresh copies of the same file — the difference is inside
run-to-run noise). The write itself is 26.9 µs median / 47.0 µs p95 per row, and the retention sweep is
amortized at 17.8 µs per recall. A write that throws is a `recall_trace_failed` non-fatal pipeline
event; the recall returns as if nothing had happened.

**One number moved.** The secret gate used to count a withheld event per encounter — the same marked
turn reached by two search texts counted twice. It counts distinct events now, because the row has to
name them and naming one event twice would be a lie about how many there were. So
`decisionTrace.suppressed[].count` for `secret_bearing_withheld` is "distinct events", not "gates
fired"; nothing about what recall returns changed.

## Running the resident process

`cogmem observatory` serves the page; it is a subcommand of the one shipped bin, so a global
install (`npm install -g cogmem`) resolves it directly. A source checkout runs
`dist/bin/observatory.js` instead, as the second unit below does.

systemd user unit, `~/.config/systemd/user/cogmem-observatory.service`:

```ini
[Unit]
Description=Cog memory observatory
After=network.target

[Service]
Type=simple
ExecStart=%h/.npm-global/bin/cogmem observatory --port 7337 --db %h/.cogmem/memory.db
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
cogmem install              # creates the companion data directory and database
systemctl --user daemon-reload
systemctl --user enable --now cogmem-observatory
```

`ExecStart` must be an absolute path to a real executable. Four variants were
tried on this machine:

| `ExecStart` | Result |
|---|---|
| `%h/.local/bin/cogmem observatory ...` | `status=203/EXEC` |
| `cogmem observatory ...` | `status=203/EXEC` |
| absolute path to an npm-installed `cogmem` wrapper | `active (running)`, answers on 7337 |
| `/usr/local/bin/bun /path/to/Cogmem/dist/bin/observatory.js ...` | `active (running)`, answers on 7337 |

`~/.local/bin/cogmem` is not where a global npm install lands: `npm config get
prefix` decides the directory, and the `cogmem` wrapper goes in its `bin/`.
Find the real path before writing the unit:

```bash
npm config get prefix        # e.g. /home/you/.npm-global
command -v cogmem            # e.g. /home/you/.npm-global/bin/cogmem
```

Substitute whatever `command -v cogmem` prints; the wrapper form is otherwise
equivalent to the bun plus entrypoint form.

A bare `cogmem` also fails, because the systemd user manager does not inherit
your shell `PATH`. Its default is
`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/snap/bin`,
which excludes `~/.npm-global/bin` and `~/.local/bin`. Confirm with
`systemctl --user show-environment | grep PATH`.

From a source checkout, skip the installed wrapper and run the entrypoint:

```ini
[Service]
Type=simple
WorkingDirectory=/path/to/Cogmem
ExecStart=/usr/local/bin/bun /path/to/Cogmem/dist/bin/observatory.js --port 7337 --db %h/.cogmem/memory.db
```

Two failure modes to expect on the first start:

- `status=203/EXEC` in `systemctl --user status` means the binary in `ExecStart`
  does not exist or is not executable. Nothing from the server is logged.
- `unable to open database file` in `journalctl --user -u cogmem-observatory` now means
  something other than a missing directory: the process creates the `--db` parent
  path itself. Check permissions on the directory, a read-only filesystem, or a
  `--db` value the service user cannot resolve to an absolute path.

Restarting drops in-flight page requests; a browser reloads and the page is there. There is no
session to reconnect, because the observatory answers plain HTTP rather than a protocol.

### Upgrading a resident process

The resident process does not hot-reload: it keeps the code it started with. So after a package
update the process still answers as the old version until it is restarted, and **both versions are
real** — one on disk, one serving. `GET /health` carries the serving process's `version`; the
upgrade supervisor's report carries the switch and the restart.

Upgrades are started from `/upgrade` in `cog`, not from a timer, and there is no automatic upgrade.
The resident writes the request and a supervisor stops, swaps, migrates, gates and restarts it; see
[`shell/UPGRADE.md`](https://github.com/liuqin164/Cog/blob/main/shell/UPGRADE.md).

Never make the service restart itself: a process that stops itself mid-upgrade leaves a unit that
is neither the old version nor the new one, and a low-privilege process usually cannot start its
own unit anyway.
