---
added: 2026-12-17
updated: 2026-12-20
decision-makers:
  - name: ChanHaeng Lee
    email: 2chanhaeng@fedify.org
    website: https://chomu.dev/
    fediverse: "acct:2chanhaeng@hackers.pub"
    github: 2chanhaeng
  - name: Hong Minhee
    email: hongminhee@fedify.org
    website: https://hongminhee.org/
    fediverse: "acct:hongminhee@hollo.social"
    github: dahlia
  - name: Hyeonseo Kim
    email: gaebalgom@fedify.org
    website: https://gaebalgom.work/
    fediverse: "acct:gaebalgom@hackers.pub"
    github: dodok8
related:
  - ./0001-confirmed-delivery-plans.md
---

ADR 0004: Delivery records before the queue
===========================================

Context and problem
-------------------

Before delivery plans, `drfed-server` registered only Fedify's `task` queue,
so `deliverActivity()` sent inside the request.  A confirmed dispatch
([ADR 0001](./0001-confirmed-delivery-plans.md)) is delivered asynchronously,
so its deliveries go through an outbox queue, and they still have to reach
every destination when the server stops in between.

The reservation commits in a database transaction, and the queue is another
store:

 -  On PostgreSQL, `PostgresMessageQueue` from `@fedify/postgres` keeps
    messages in a table and deletes a message before its handler runs.
 -  On PGlite, `@fedify/pglite` ships no queue, so Fedify's in-process
    `InProcessMessageQueue` is used, and it is empty after a restart.

Neither can enqueue a message in the transaction that reserved the dispatch.
The parent issue, [#145], does not promise exactly-once effects on remote
servers.  A debugging tool, though, has to show what it meant to deliver and
what became of each delivery.

[#145]: https://github.com/fedify-dev/drfed/issues/145


Decision
--------

### Queue

 -  `drfed-server` registers an outbox queue: `PostgresMessageQueue` on
    PostgreSQL and `InProcessMessageQueue` on PGlite.  Neither is treated as
    durable.  The dispatch, the destinations of its plan, and their
    deliveries are the durable record of what has to run.
 -  Each destination is recorded, signed, and handed to the queue on its own,
    so that it keeps its own delivery record and fails on its own.
 -  `sendActivity` answers after its destinations are handed to the queue.
    A failed hand-over still answers with the dispatch, since the
    reservation has committed.
 -  Recipients on the same server are delivered over HTTP like any other.
 -  Fedify's default retry policy applies.

### Records

 -  A delivery is recorded as `queued` before its message is enqueued.  Under
    a lock of the destination, `deliverToInbox()` records a delivery when the
    destination has none and reuses the latest one when it is `queued` or
    `failed`, then enqueues the message under that delivery's ID.  A
    destination whose latest delivery has ended, as `sent`,
    `permanently_failed`, or `abandoned`, is left as it is.
 -  The delivery references its destination through a nullable
    `activity_deliveries.plan_destination_id`, set to null when the
    destination is deleted and allowed only on outbound deliveries.  A
    destination has no status and no reference to a delivery; its status is
    that of its latest delivery.
 -  `activity_deliveries.enqueued` records when the queue took the message,
    for every outbound delivery handed to the queue.  A failure to write it
    is only logged.
 -  `ActivityDispatch.deliveryCounts` counts a destination as `reserved` when
    it has no delivery or its latest delivery is `queued` with no `enqueued`;
    as `queued` when that delivery has `enqueued`; and otherwise by the
    status of its latest delivery.

### Recovery

 -  At startup, before serving and before the outbox worker starts,
    `recoverDispatches()` hands over again, under the same delivery, every
    destination without a delivery and every destination whose latest
    delivery is `queued` or `failed` and has no message left in the queue.
 -  On PostgreSQL, `listWaitingDeliveries()` reads the delivery IDs of the
    messages left in the table of `@fedify/postgres`.  On PGlite, no message
    survives a restart.
 -  A failed hand-over is logged, and the server starts anyway; the next
    start tries again.
 -  The outbox worker starts once the server listens.

### One hand-over per reservation

 -  `deliverDispatch()` is called once per reservation: by `sendActivity`
    only for the request that reserved the dispatch, and by recovery once
    before serving.  A repeated request with the same idempotency key hands
    nothing over.
 -  The destination lock prevents two delivery records for one destination,
    not two enqueues of one delivery.
 -  This relies on one server per database.  The documentation advises one
    server per database for now; nothing enforces it.

### Execution identifiers

The records follow the execution units of [fedify#1316].  A dispatch is
DrFed's record of a confirmed send and exists before any Fedify call; it can
span several of Fedify's broadcasts, since each hand-over and each recovery
is its own call.  A destination is a planned delivery obligation, an
`activity_deliveries` row records one obligation being carried out, and
`activity_delivery_attempts` holds its attempts.  Fedify's `broadcastId`,
`deliveryId`, and `attemptId` are not stored; where to store them is decided
with the retry work of [#145].

[fedify#1316]: https://github.com/fedify-dev/fedify/issues/1316


Rationale
---------

Recording the delivery before enqueuing it leaves evidence of the intended
delivery even when the process stops before the queue takes it, and gives
recovery a record to reuse.  A message enqueued again under the same ID
settles the record it belongs to ([first review][freeze-review]).

The reference points from the delivery to the destination for two reasons.
With the reference on the destination, recording a delivery and pointing to
it would take two statements, and a process stopping between them would leave
a delivery that nothing points to and recovery cannot reuse.  A destination
can also have several deliveries, since the manual retry of [#145] records a
new one after a finished one ([plan tables][plan-tables]).

Recovery reads the queue table rather than `enqueued` because
`@fedify/postgres` deletes a message before its handler runs.  A delivery
whose process died while handling it has `enqueued` set and no message left,
so `enqueued` alone would never recover it.  Reading the table also removes
the duplicate of a process that stopped after enqueuing and before writing
`enqueued`, since that message is still in the table ([#212]).  `enqueued`
stays so that `deliveryCounts` can count a `queued` delivery without it as
`reserved`, like a destination without a delivery, since no hand-over is
recorded for it ([reserved count][fedify-review]).

The worker starts after the server listens because deliveries to the server's
own instances, and the key fetches that remote inboxes make, need the server
to answer.  Starting the worker earlier left failure records on every
restart.

Delivering to local recipients over HTTP keeps one path and one set of
records.  The receiving instance records the inbound delivery through the
same recorder as one from elsewhere, which is what a debugging tool should
show ([federation design][federation-design]).

The single-server rule is advice, not enforcement.  Several servers on one
database each run recovery and can send the same delivery twice.  Ruling out
such deployments, or refusing to start a second server, could undermine the
appeal of DrFed before support for several servers is designed
([one server per database][one-server]).

The design has costs:

 -  A delivery whose worker stopped after sending and before settling it is
    sent again.  [#145] allows such duplicates.
 -  Recovery depends on the table layout and message format of
    `@fedify/postgres`.  A missing table or column fails startup, but a
    changed message format silently yields an empty set, and recovery hands
    every delivery in progress over again.  A test with the real
    `PostgresMessageQueue` catches the change when Fedify is upgraded
    ([queue test review][queue-test]).
 -  A destination not handed over while the server runs waits for the next
    restart, until the manual retry of [#145] can hand it over.
 -  A delivery handed over again by recovery starts its automatic retries
    from zero, and on PGlite a restart resets the delay and count of every
    pending retry.

Revisit this decision when:

 -  DrFed supports several servers on one database, which needs recovery to
    tell its own deliveries from another server's.
 -  `@fedify/postgres` changes its table layout or message format, or offers
    a way to list waiting messages.
 -  [#145] adds the manual retry, a hand-over while the server runs, or
    Fedify's execution identifiers.
 -  A queue becomes available that can enqueue in the reservation's
    transaction.

[freeze-review]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7583608292
[plan-tables]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7584086442
[#212]: https://github.com/fedify-dev/drfed/pull/212
[fedify-review]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7616202703
[federation-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7587316654
[one-server]: https://github.com/fedify-dev/drfed/pull/212#discussion_r4960402727
[queue-test]: https://github.com/fedify-dev/drfed/pull/212#discussion_r4903145720


Alternatives considered
-----------------------

 -  *Recover only the destinations that point to no delivery.*  The
    [first design][first-design] gave each destination a nullable reference
    to its delivery and recovered those whose reference was still empty.  A
    delivery can be recorded before its enqueue succeeds, so recovery has to
    take unfinished destinations that already have one
    ([first review][freeze-review]).  With the reference on the destination,
    a stop between recording the delivery and writing the reference left a
    delivery that nothing pointed to, and a destination could name only one
    delivery ([plan tables][plan-tables]).
 -  *Recover by `enqueued`.*  The [plan tables][plan-tables] took a `queued`
    delivery with `enqueued` set as still waiting in the queue.  That cannot
    recover a delivery whose process died while handling it, since
    `@fedify/postgres` has already deleted its message ([#212]).
 -  *Treat the queue as durable.*  The reservation commits before the
    enqueue, so either queue can lose a message, and the in-process queue
    loses every message on a restart ([first design][first-design]).
 -  *Refuse a second server, for example with an advisory lock.*  A review
    proposed enforcing the single-server rule ([review][single-server-review]).
    It was left as advice so as not to rule out deployments with several
    servers ([one server per database][one-server]).
 -  *Store Fedify's execution identifiers now.*  Nothing in this design needs
    them: a delivery is tied to its destination by `plan_destination_id`, and
    a message to its delivery by the ID it carries.  The identifiers describe
    attempts and retries, which belong to [#145]
    ([federation design][federation-design]).

[first-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7575666319
[single-server-review]: https://github.com/fedify-dev/drfed/pull/212#discussion_r4903153020
