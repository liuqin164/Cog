# Commitment book contract (v1)

A promise said out loud — "周五前回那封邮件", "我明天把文件发你", "客服说明天答复我" — is a turn
with a time obligation attached. This face is the fourth compiled book (F16 of #193): it records who
promised what, when it comes due, how it closed, and it keeps the two disciplines that make a
reminder bearable — **announce once** and **ask once**. The profile book compiles the person, the
session book the scene, the procedure book the craft, this book the unfinished things.

The code is `src/commitment/` (`CommitmentRecognition.ts`, `CommitmentBook.ts`), reached as
`MemoryKernel.commitments` and through `KernelAgentMemoryBackend.listCommitments` /
`.surfaceCommitments` / `.askCommitments` / `.dismissCommitment` / `.snoozeCommitment`. It is held to this document by
`__tests__/commitment-book.contract.test.ts`, which reads the frozen tables below and fails when
code and contract disagree. Version: `COMMITMENT_CONTRACT_VERSION = 1`.

## What this face does not do

- **No model on the hot path.** Recognition and completion are deterministic lexical rules. A miss
  is silent; the seed set measures precision and recall instead of trusting the rules by inspection.
- **No task manager.** Only promises spoken in conversation enter. There is no priority, project or
  recurring-task vocabulary; that would be a GTD product, not this book.
- **No new storage.** An `OPENED` row is the promise, a `CLOSED` row is its completion or
  cancellation, and `SURFACED` / `ASKED` / `DISMISSED` / `SNOOZED` rows are the discipline marks;
`RESCHEDULED` moves the due instant itself. No
  table, no column, no migration.
- **No observatory view this round.** The book is readable through the kernel and host API; the
  observatory page belongs with #136's follow-on design.
- **No occasion logic.** A candidate carries whatever the caller declared, as F6 does; F8 owns
  occasion trust.

## Owners (frozen)

| Owner | Means |
|---|---|
| `user` | The owner promised the agent (or themselves, in the agent's hearing). |
| `agent` | The agent promised the owner. Symmetric: the same rules, the same book, the same due marks. |
| `third-party` | Someone else promised the owner ("客服说明天答复我"). Recorded as `tentative`, because the promise was reported, not heard. |

## Statuses (frozen)

The state machine is **derived**, not stored: a clock alone never writes a row.

| Status | Means |
|---|---|
| `pending` | Open, and either no due instant or more than `COMMITMENT_DUE_SOON_MS` (24 h) away. |
| `due_soon` | Open, due within 24 h. |
| `overdue` | Open, past its due instant. |
| `completed` | Closed by completion evidence. |
| `cancelled` | Closed by the owner's cancellation. |

## Recognition (the rules)

A clause is a promise when it has a **future marker** (`明天`, `周五前`, `下周`, `月底`, `会`, `要`,
`将`, an `N 天后` form, or an English equivalent), an **action**, and a **first person** — or when a
**third party's promise verb** (`说`, `答应`, `承诺`, `表示`) is followed by a **recipient cue**
(`给我`, `回我`, `答复你`). The due instant or event condition is parsed from the same clause.

Refused, because the shape is not a promise: questions and requests, hypotheticals (`如果`), speaker
hedges (`可能`, `应该`, `尽量`), habits (`一般`, `通常`, `每次`), the past (`昨天`, `已经` without a
future marker), negation (`不会`, `不打算`), wishes (`希望`, `想`) and corrections (`不对，是周四`,
`我记错了`). A correction revises an earlier fact; it promises nothing, so it earns no reminder.
A third party's plan without a recipient ("他说他明天要去跑步") is refused; a reported promise to
the owner is not. A future report clause such as `明天我会把X后告诉你` or `发完X跟你说一声` is an
acknowledgement of the existing task, not a separate reminder; it does not open another promise.
An earlier restatement of an already-open user promise with the same action and content does not
create a duplicate unless it explicitly asks to reschedule.

A conditional promise (`收到货以后我马上处理退款`, `等发货后我再联系你`) carries its
`dueCondition` and no `dueAt`: only the event can start its clock. The companion's receipt confirms
that the conditional promise is recorded, states that it has no calendar due time and becomes due
only when the condition holds, and does not ask whether to record it merely because it is
conditional. A numeric date such as `3/4` remains genuinely ambiguous and is asked before recording.
The soft markers (`稍后`, `尽快`) get the frozen 24-hour horizon.

Day boundaries and the `18:00` / `22:00` instants are the project's time zone, not UTC. The book
passes the `EventStore` project zone into `recognizeCommitments`, which passes it to
`parseCommitmentDue`; a project with no configured zone uses the host zone, then UTC.

## Completion and cancellation

Completion evidence is the owner's own word, in a later turn from the same side: explicit
(`已经发了`, `交完了`, `搞定了`, English `sent` / `done`) closes the promise and appends the
evidence turn to its `sourceRefs`; a recorded artifact may also close it by naming the commitment in
event metadata (`completesCommitment`). A **hedged** report (`应该已经发了`, `好像交了`) is ambiguous:
it closes nothing and earns **one** question, at a natural moment, ever — the `ASKED` row is the
mark. Completion matching requires shared content cues, so "邮件已经回了" does not close the promise
about the invoice. A report from someone else (`小周说我已经交了`) is not the owner's own
confirmation and closes nothing. A completion claim dated before the promise was opened (`昨天已经
交了` for a promise opened today in the project's local calendar) is treated as ambiguous and leaves
the promise open with a question. A partial-payment report that states the remaining amount and date
(`剩下的6000下周五前还`) opens a separate user promise for the remainder; it does not silently
close or rewrite the original promise, and the receipt says the original remains unchanged. When
asked why two entries exist, the answer states that the original is still open and the remainder is
a separate promise.

A bare 「做完了」 / 「搞定了」 / 「完成了」 immediately after one reminder (within 24 hours of its
surface mark) closes that single advertised promise even with no shared cue. If two or more promises
were surfaced in that window, it closes none and writes no question.

## Announce once, ask once

`dueForAgent` is scoped to the calling agent when the promise's turn named one, so in a project with
several agents a promise wakes only the agent that made it.

`surfaceDue` returns the `due_soon` and `overdue` promises and writes a `SURFACED` row keyed by the
due instant. A second query for the same occurrence returns nothing, including after a restart. The
same mark is what F6's proactive candidate reads, so the shell cannot announce it twice either.
`askOnce` works the same way with `ASKED`.

`dismiss` silences one reminder for its current due instant and leaves the promise in the book. That
is F7's feedback loop read as a book mark until F7 lands; when F7 owns per-class weights, the mark
becomes its input rather than the whole rule.

## Snooze (defer, not dismiss)

After a promise has been announced, the owner may ask to hear it later — 「等会再说」,
「一小时后」, 「明天再说」. Reading that turn and choosing the resume instant is **conversation-layer
judgement**: the companion model decides, and calls `snooze` with the instant it chose and a short
reason. The book does not parse deferral language, does not own a cue table and does not choose a
default instant; a caller that cannot decide yet does not write a snooze row. What the book
guarantees is deterministic:

- **The instant is the caller's, recorded verbatim.** `resumeAt` must be finite and strictly after
  `now`; anything else is `invalid_commitment_resume`. The `SNOOZED` row carries `resumeAt` and the
  caller's `reason` when given, and a restart replays it.
- **Silence until then, one announcement after.** Before `resumeAt`, `surfaceDue` and
  `dueForAgent` do not hand the promise out. At `resumeAt` the promise is a new occurrence: one
  `surfaceDue` returns it and writes a new `SURFACED` mark; a second query is silent again. The
  promise's own due instant and derived status do not change.
- **Three snoozes per original due instant.** A fourth call is refused with
  `commitment_snooze_limit`. The promise stays in the book (`list`, `audit`) and in any morning
  summary that reads the book; it is only the proactive deferral that stops.
- **A snooze is not an ignore.** It writes no `SURFACING_FEEDBACK_RECORDED` row, so F7's
  ignore-streak, level and cooldown are untouched. It is an explicit instruction, not neglect.
- **The resume still goes through F18.** The book only decides that the promise is due again; the
  router still applies the occasion, the night window and the urgency. A snooze is not a direct
  path to speech.
- **Dismiss and snooze are independent marks.** `dismiss` silences the current occurrence (the
  original due, or the latest resume instant); `snooze` moves the occurrence to the resume
  instant. A dismiss after a snooze silences the resume occurrence; a snooze after a dismiss creates
  a new occurrence that may surface.

## Snooze rules (frozen)

| Rule | Value | Means |
|---|---|---|
| `maxSnoozes` | `3` | Snoozes allowed per promise per original due instant; the next call is refused. |

## The face (frozen)

| Method | Writes | Does |
|---|---|---|
| `compile` | `OPENED` / `CLOSED` rows | Re-derive from the raw turns and append only what is new. Idempotent; safe at every turn boundary and at DREAMING. |
| `list` | — | The visible book, filtered by owner and derived status. |
| `surfaceDue` | a `SURFACED` row per occurrence | The arrived promises, announced once. |
| `dueForAgent` | — | The agent's own arrived promises for its wake assembly. Pure: reading does not consume the announce mark. |
| `askOnce` | an `ASKED` row per promise | The one question an ambiguous completion earns. |
| `dismiss` | a `DISMISSED` row | Silence one reminder for its current occurrence. |
| `snooze` | a `SNOOZED` row | Silence an announced promise until the caller's `resumeAt`; a closed promise is returned unchanged. |
| `reschedule` | a `RESCHEDULED` row | Move the promise's due instant on the owner's explicit instruction; a closed promise is returned unchanged. |
| `complete` | a `CLOSED` row | Close on completion evidence (a real event in the project). |
| `cancel` | a `CLOSED` row | Close on the owner's cancellation. |
| `correctContent` | an `UPDATED` row | Replace the promise's wording on the owner's explicit correction; the opening row stays as evidence. |
| `correctContentFromText` | an `UPDATED` row | Apply a plain-chat wording correction when exactly one open promise matches; ambiguous targets are left alone. |
| `skipOccurrence` | a `SKIPPED` row | Skip one occurrence of a recurring promise and advance to the next; the series stays open. |
| `changeRecurrenceFromText` | a `SKIPPED` or `CLOSED` row | Apply a plain-chat recurring skip or series cancellation when exactly one series matches. |
| `rescheduleFromText` | a `RESCHEDULED` row | Move an open promise's due instant from owner text (including a reported third-party reschedule) and synchronize its wording with the new time when the match is by content; an ambiguous target is refused. |
| `cancelMinuteFromText` | a `CLOSED` row | Cancel the one open relative-minute reminder when the owner says not to remind; ambiguous sets are left alone. |
| `changeLead` | an `UPDATED` row per child | Replace an advance reminder's lead on the owner's explicit instruction; the parent keeps its due and the child moves to parent minus lead. |
| `resetDue` | an `UPDATED` row per parent and child | Return a promise and its lead to the tentative condition on the owner's instruction. |
| `completeBatchFromText` | `CLOSED` rows | Close two open promises on a batch completion; three or more is refused as ambiguous. |
| `cancelBatchFromText` | `CLOSED` rows | Close two open promises on a batch cancellation; three or more is refused as ambiguous. |
| `audit` | — | Every commitment row for the project, oldest first. |

Adding a method is an additive change and does not bump the constant. Removing or renaming one does.

## Entry fields (frozen)

| Field | Means |
|---|---|
| `commitmentId` | Stable id of (project, source turn, clause index). |
| `owner` | `user`, `agent` or `third-party`. |
| `agentId` | The agent whose turn made an `agent` promise, when the ledger named one; an unnamed one belongs to the single-agent case. |
| `content` | The clause, quoted. Never a paraphrase. |
| `recipient` | The named person the promise is with or directed to, when the clause or its lead-in names one. |
| `dueAt` | The due instant, when the clause names one. |
| `dueCondition` | The event condition, when the clause names one instead of an instant. |
| `status` | One of the five derived statuses. |
| `confidence` | `explicit` for a first-person promise with a date; `tentative` for a reported third-party promise or a conditional one. |
| `sourceRefs` | The turn that made the promise and, once closed, the turn that closed it; never empty. |
| `openedAt` | When the promise was made. |
| `surfacedAt` | When it was announced, once. |
| `resumeAt` | The instant a snoozed promise may be announced again; absent when it is not snoozed. |
| `snoozeCount` | Snoozes recorded against this promise's original due instant. |
| `askedAt` | When the one ambiguity question was asked. |
| `closedAt` | When it was completed or cancelled. |
| `version` | 1 for the opening row, +1 per close. |

## Book events (frozen)

| Type | Written when | Payload |
|---|---|---|
| `COMMITMENT_OPENED` | A compile derives a promise it had not recorded. | `commitmentId`, `projectId`, `owner`, `content`, `recipient?`, `dueAt?`, `dueCondition?`, `confidence`, `sourceRefs`, `openedAt`, `version` |
| `COMMITMENT_CLOSED` | Completion or cancellation evidence lands. | `commitmentId`, `projectId`, `status`, `closedAt`, `sourceRefs`, `version` |
| `COMMITMENT_SURFACED` | A due promise is announced. | `commitmentId`, `projectId`, `dueKey`, `at` |
| `COMMITMENT_ASKED` | The one ambiguity question is asked. | `commitmentId`, `projectId`, `question`, `at` |
| `COMMITMENT_DISMISSED` | A reminder is silenced for its occurrence. | `commitmentId`, `projectId`, `dueKey`, `at` |
| `COMMITMENT_SNOOZED` | The owner defers an announced promise to a chosen instant. | `commitmentId`, `projectId`, `dueKey`, `resumeAt`, `reason?`, `at` |
| `COMMITMENT_RESCHEDULED` | A later owner-confirmed due instant replaces the opening one. | `commitmentId`, `projectId`, `dueAt`, `reason?`, `at`, `version` |
| `COMMITMENT_UPDATED` | An owner-confirmed wording fix, or a recurring promise's completed occurrence advanced to its next due instant. | `commitmentId`, `projectId`, `content?`, `dueAt?`, `completionAt?`, `at`, `version` |
| `COMMITMENT_SKIPPED` | One occurrence of a recurring promise is skipped and the next due instant is recorded. | `commitmentId`, `projectId`, `dueKey`, `dueAt`, `evidenceEventId`, `at` |

## Errors (frozen)

| Code | When |
|---|---|
| `project_id_required` | A call names no project. |
| `commitment_id_required` | A call names no commitment. |
| `commitment_unknown` | The commitment has no row in this project. |
| `commitment_not_surfaced` | A snooze names a promise the book has not announced. |
| `commitment_snooze_limit` | The promise already has three snoozes for this original due instant. |
| `invalid_commitment_evidence` | Completion or cancellation names an event that is not in the project. |
| `invalid_commitment_resume` | The resume instant is not finite or not after `now`. |
| `invalid_commitment_due` | A reschedule due instant is not a positive finite time. |
| `invalid_limit` | A read limit is not a positive integer. |

## The seed gate

`__tests__/fixtures/commitment-seed.ts` is the F13-style seed set: explicit promises that must be
captured (owner and due kind asserted) beside ordinary talk that must not be. Precision and recall
are computed over it and the contract test refuses the round below 90% for either. The set is
curated, not an independent benchmark; the numbers are reported as measured, with that boundary.
