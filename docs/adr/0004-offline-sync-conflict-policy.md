# ADR 0004: Split conflict resolution by data class

Status: Accepted
Date: 2026-09-18

## Context

Trainers work in basements with no signal. The PRD requires offline logging of
workouts, attendance and cash payments, with auto-sync on reconnection, and
specifies "last-write-wins for workout logging; strict transaction
serialization for financial ledger adjustments".

A single conflict strategy cannot serve both. Last-write-wins applied to money
silently destroys payments: two devices recording the same $500 cash settlement
would leave one entry, or worse, LWW on a balance field would lose one of two
genuinely distinct payments.

## Decision

Resolve conflicts by data class:

- **Workout logs, biometrics, notes** — last-write-wins on `updated_at`. Losing
  a redundant edit to a set log is acceptable; blocking the trainer is not.
- **Financial and attendance operations** — never LWW. These are append-only
  *intents* applied serially on the server. A genuine conflict (an invoice
  already settled, a credit already burned) returns a typed conflict that the
  app surfaces to the trainer rather than resolving on its own.

Safety rests on two mechanisms:
- **Client-minted UUIDv7 primary keys**, so a row created offline keeps its
  identity and a replay is recognisable as the same row.
- **`Idempotency-Key` on every mutating endpoint**, backed by a table storing
  the request hash and stored response. Replaying an outbox batch three times
  produces exactly one journal entry.
- **The operation id on every sync push operation**, backed by
  `sync_applied_ops` (2026-12-21): an operation already applied is answered
  with its stored result rather than applied again. Before it, a replayed
  partial `payment.record` recorded the payment twice, because the push
  endpoint carries no `Idempotency-Key` and a payment's id was minted by the
  server. Payments now also accept the device's id.

A whole programme is last-write-wins, but its structure is merged rather than
replaced: `program.save` deletes only the blocks, days and prescriptions the
device lists in `removed_ids`, so a save can never delete what its device
never saw.

A set removed from a workout is an intent like any other, not a missing row:
`workout.delete_set` marks it deleted, and a correction that arrives later
under the same id does not bring it back (2026-12-22). A swapped exercise and
its note are separate operations on one row, so last-write-wins applies to
each alone.

An expense is money, so it is an intent too (2026-12-22): `expense.record` and
`expense.void`, and no operation that edits one. A wrong amount is voided and
entered again. Voiding twice is answered as done, because two devices asking
for the same thing do not disagree.

## Consequences

Good:
- Money is never silently lost or duplicated by a sync race.
- The offline outbox can retry aggressively, which is what makes flaky gym
  connectivity tolerable.

Costs:
- The client must implement real conflict UI for financial operations instead
  of resolving everything automatically.
- Every mutating endpoint carries idempotency bookkeeping. This is not optional
  polish; it is load-bearing.
