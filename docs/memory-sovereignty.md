# Memory sovereignty (#163, F9)

The owner's controls over memory, next to the sensitivity marks of #164. Four actions, one audit:

- **Pause** stops intake while the owner wants a window off the record. It is a kernel state checked
  on the write path, not a read-time filter: a paused project appends no ledger row at all.
- **Delete by time range** removes a half-open window `[start, end)` from the ledger, from the
  compiled books that cite it, and from the graph derived from it. It erases the window from the
  database file too, and removes the local whole-copy artifacts that can contain it.
- **Export** writes a human-readable archive, not a database dump. It reads the current ledger and
  books, so an exported file cannot contain a range that was deleted.
- **Audit** is the owner's read of the first three: action, range, counts and time.

The code is `src/sovereignty/MemorySovereigntyService.ts`, reached through `kernel.sovereignty`.
This document is held by `__tests__/memory-sovereignty.contract.test.ts`, which reads the frozen
tables back and compares them with the exported constants.

## What this face does not do

- **No model call.** Pause, deletion and export are deterministic.
- **No second store.** Pause lives in `_meta`; the control history lives in
  `governance_audit_log`. Memory itself is still only the ledger and its projections.
- **No content in the audit.** A `delete_range` row carries the window, the counts and the time.
  It never carries the deleted text.
- **No claim about real-person readability.** The archive format and structure are self-checked
  here. "A person who does not read code can follow it" is a merge-acceptance judgement for
  Susan/Ryu, not something this round claims to have passed.

## Shell entry points (#232)

The resident's three commands are the owner's way in. Each is a thin call into this face, not a
second implementation:

| Command | Calls | Does |
|---|---|---|
| `/forget <from> <to>`, then `/forget confirm` | `deleteRange` | Shows the half-open window and its ledger row count first; the confirm deletes exactly that window and answers with the audit id and counts. |
| `/export [path]` | `exportArchive` | Writes the archive (default `<dataDir>/exports/memory-<time>.md`) and answers with the path and counts. |
| `/correct <key> <value>` | `ProfileCompiler.correct` | Records the owner's turn, corrects one current profile entry, and recompiles that ledger; the next recall reads the new value. |
| `/correct <practice> <new practice>`, then `/correct confirm` | `ProcedureCompiler.compile` over a `metadata.procedureCorrection` turn | When no profile entry matches, proposes the practice replacement first; the confirm writes the mark and recompiles, so the new practice is current and established (#264). |

The commands add no deletion or export semantics of their own: the preview counts ledger rows with
the same half-open `occurredAt` filter `deleteRange` uses, and `/export` names no section the archive
does not already carry. A preview lives in the resident process, so a restart asks for a fresh
preview instead of resuming a confirmation the owner can no longer see.

## The face (frozen)

| Method | Does |
|---|---|
| `status` | Reads whether the project is paused and since when. |
| `pause` | Stops intake for the project; idempotent. |
| `resume` | Ends the pause; later writes land normally. |
| `deleteRange` | Deletes `[start, end)` and its derived rows, then recompiles. |
| `exportArchive` | Writes the Markdown archive to `outputPath`. |
| `audit` | Lists this project's sovereignty actions, newest first. |

## Actions (frozen)

| Action | Written when |
|---|---|
| `pause_recording` | A pause begins. |
| `resume_recording` | A pause ends. |
| `delete_range` | A range deletion commits. |
| `export_archive` | An archive is written. |

## Status fields (frozen)

| Field | Means |
|---|---|
| `projectId` | The project scope the status was read for. |
| `paused` | Whether intake is currently refused. |
| `since` | The pause instant, present as a field; undefined when not paused. |

## Audit fields (frozen)

| Field | Means |
|---|---|
| `auditId` | The audit row's id. |
| `action` | One of the frozen actions. |
| `projectId` | The project scope, as the caller named it. |
| `range` | The action's window; an instant action has `start === end`. |
| `counts` | What the action counted; pause uses `{}`. |
| `createdAt` | When the action was recorded. |

The stored `project_id` is `sha256:<scope>`, so the audit table does not carry the plain project
name. The read maps it back to the caller's scope.

Rows created in the same millisecond keep their write order: the tie-breaker is the table's
`rowid`, not the random `auditId`. Two actions that land in one millisecond therefore always read
newest-first, and the order does not change between runs.

## Delete counts (frozen)

| Count | Means |
|---|---|
| `events` | Ledger rows removed from the window. |
| `derivedEntries` | Compiled-book rows outside the window whose `sourceRefs` cite it. |
| `entryVersions` | Every version removed from the affected entry streams. |
| `facts` | Facts attached to a removed event. |
| `beliefs` | Beliefs sourced from a removed event. |
| `entityMentions` | Mentions attached to a removed event. |
| `episodes` | Episodes overlapping the window. |
| `frames` | Frames belonging to a removed episode. |
| `projectBranches` | Legacy project branches for the project. |
| `topologyMembership` | Legacy topology rows naming a removed event. |
| `interactionUnits` | Interaction units whose messages were removed. |
| `pendingBindings` | Pending interaction references belonging to those units. |
| `cognitiveNodes` | Legacy cognitive nodes for the project or a removed event. |
| `traceEvents` | Recall traces stamped inside the window. |

Every field is present on every result; a field that removed nothing is `0`.

## Export sections (frozen)

| Section | Carries |
|---|---|
| `Conversations` | Ledger turns, each with time, role, event id and sensitivity label. |
| `Profile` | Facts, preferences, relations and ongoing entries with their recorded time. |
| `Procedures` | The procedure book's entries and steps. |
| `Commitments` | The commitment book's promises, status and due time. |
| `Memory graph` | Active Atlas nodes by type and label. |

## Export counts (frozen)

| Count | Means |
|---|---|
| `events` | Conversation turns written. |
| `profile` | Profile entries written. |
| `procedures` | Procedure entries written. |
| `commitments` | Commitment entries written. |
| `graph` | Graph nodes written. |

## Errors (frozen)

| Code | Raised when |
|---|---|
| `project_id_required` | The project id is missing or whitespace only. |
| `recording_paused` | A write is attempted while the project is paused. |
| `invalid_sovereignty_range` | `start` or `end` is not finite, or `start >= end`. |
| `invalid_sovereignty_path` | The export path is empty. |
| `invalid_limit` | The audit limit is not a positive integer. |

## Pause policy (frozen)

| Entry | Paused behaviour |
|---|---|
| `recordRawEvent` / conversation capture / tool calls | refused with `recording_paused`; no ledger row |
| `ingest` | refused with `recording_paused`; no neuron, no ledger row |
| Anything already recorded before the pause | unchanged and readable |

An attempted write during a paused window is not buffered and not written later. The owner's read
is `status`, which names the pause instant; the shell can show it.

## Exclusion directives (owner "don't remember this")

An explicit exclusion marks the raw event `metadata.memoryExcluded` instead of deleting it. The raw
ledger row remains (non-delete), and the exclusion is applied to derived surfaces: excluded events
are omitted from FTS/CJK projections, profile/procedure/commitment/goal/dream inputs, episode
summaries (redacted), and late-added or stale Atlas episode documents. A late exclusion also clears
the affected episode's semantic summary and topic path and removes stale Atlas documents; the
underlying raw history is not rewritten.

Still pending a product decision for Ryu: whether backups and Markdown exports should omit excluded
raw text, whether `memory status.rawEventCount` should exclude excluded rows, and whether raw recall
or observatory raw search should continue to present the old corrected turn; the current code keeps
raw history and raw presentation while derived surfaces filter it.

For encrypted projects, normal events still leave these projections in plaintext pending a product
decision: `memory_episodes.summary` (original text), `memory_atlas_documents` (`label`, `summary`,
`metadata_json`, `source_id`, `topic_path`), `memory_atlas_fts`, `memory_edges.target_id`, and
`memory_edge_supports.target_id`. The raw `memory_events.payload_json` is `enc:v1:` and raw
FTS/CJK/embedding rows are empty, so encrypted raw search returns 0 while Atlas search works from the
plaintext projections. Three scope options remain open: whole-column encryption (11 column/table
combinations; search paths need decryption or in-memory indexing), opaque IDs (removes identifier
duplication only; labels/summaries/FTS still expose text), or no Atlas/FTS for encrypted projects
(removes all 11 plaintext projections; recall would need a decrypt-scan or honest no-search path).

## Range deletion policy (frozen)

The window is half-open: `start <= occurredAt < end`.

1. Ledger rows in the window are removed.
2. Every `profile-entry:*`, `procedure-entry:*` and `commitment:*` stream with a version citing a
   removed event is removed whole, so no older or newer version survives as a ghost.
3. Neurons, facts, synapses, beliefs, entity mentions and their vectors sourced from those events
   are removed.
4. Episodes overlapping the window and their frames are removed.
5. Atlas documents citing the window are removed, then the Atlas is rebuilt from the remaining
   ledger.
6. The profile, procedure and commitment books recompile. Their visible read is the proof: an
   entry whose evidence is gone does not come back.
7. The database is rewritten physically, not only logically: `secure_delete` zeroes deleted cells,
   `VACUUM` drops pages that no table references, and a WAL checkpoint follows the rebuild so the
   main database file no longer holds pre-deletion page images.
8. Nightly snapshots, weekly archives and Markdown exports inside the data directory are removed
   whole when they were created at or after the earliest deleted row was recorded, because a copy
   can contain that row. They are not rewritten: a snapshot's checksum and manifest describe the
   point in time it was taken.

Coverage stops at the machine. Exports written outside the data directory and backups copied to
another machine are not reached by `/forget`; the confirm receipt names both as out of scope. A
snapshot or export older than every deleted row is kept: it cannot contain the window.

Session summaries are read-time views of the ledger, so removing the ledger rows is what removes
them. The audit row is written after the delete transaction and before the recompile, so a failed
recompile cannot hide that the deletion happened. Its `details_json` also carries the artifact
counts, so the owner's read shows what was handled and what was not.

## Export policy (frozen)

- Sections appear in the frozen order above; headings are `## <Section>`.
- Each conversation turn names its ISO time, role and event id.
- Each entry names its source when the book carries `sourceRefs`, and its sensitivity label when
  the cited event carries a secret or life-sensitivity mark.
- The archive is built from the current ledger and books, so deleted ranges are absent.
- The export's audit row carries the path and counts, never the text.

Projectless scope (`''`) is supported: pause and deletion still work on its ledger, and the
project's books are empty because the book compilers require a named project.
