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
related:
  - ./0002-bounded-recipient-resolution.md
  - ./0003-sending-documents-through-fedify.md
  - ./0004-delivery-records-before-the-queue.md
---

ADR 0001: Confirmed delivery plans
==================================

Context and problem
-------------------

A developer who sends a saved activity needs to see who will receive it
before the actor's outbox changes or anything leaves the server.  Previewing
and committing a local write settle what is saved, not where it is sent.

Who receives an activity follows from its addressing, which can name remote
collections whose members change between being shown and being sent.
Resolving the addressing can also fail in part: a remote server times out,
refuses access, or lists more than DrFed reads.  A client can lose the
response to a send and retry it.

DrFed is a debugging tool, so what was planned, confirmed, and sent has to
stay readable afterwards, including plans that were never sent.  Refusing to
send is better than sending to an audience other than the one shown.

The delivery engine and the delivery monitor are separate work in [#145] and
[#146].  This record covers how a send is requested, confirmed, and recorded.
[ADR 0002](./0002-bounded-recipient-resolution.md) covers how recipients are
resolved, [ADR 0003](./0003-sending-documents-through-fedify.md) which
document is sent, and [ADR 0004](./0004-delivery-records-before-the-queue.md)
how deliveries survive a stopped process.

[#145]: https://github.com/fedify-dev/drfed/issues/145
[#146]: https://github.com/fedify-dev/drfed/issues/146


Decision
--------

Sending a saved activity takes two GraphQL mutations: `planActivityDelivery`
stores a plan, and `sendActivity` confirms it.  `cancelActivityDeliveryPlan`
discards a plan.

~~~~ graphql
type Mutation {
  planActivityDelivery(input: PlanActivityDeliveryInput!): ActivityDeliveryPlanResult!
  sendActivity(input: SendActivityInput!): SendActivityResult!
  cancelActivityDeliveryPlan(input: CancelActivityDeliveryPlanInput!): CancelActivityDeliveryPlanResult!
}

input PlanActivityDeliveryInput {
  activityId: ID!
  destinationOverride: DeliveryDestinationOverrideInput
}

input DeliveryDestinationOverrideInput {
  actorIds: [ID!]! = []
  collectionIds: [ID!]! = []
  includeFollowers: Boolean! = false
}

input SendActivityInput {
  planId: ID!
  idempotencyKey: UUID!
  proceedWithResolvedSubset: Boolean! = false
}

union ActivityDeliveryPlanResult = ActivityDeliveryPlan | ActivityDeliveryFailure
union SendActivityResult = ActivityDispatch | ActivityDeliveryFailure
union CancelActivityDeliveryPlanResult = ActivityDeliveryPlan | ActivityDeliveryFailure
~~~~

### Plans

 -  A plan is a snapshot of who the activity would reach: the revision it
    was made from, the sending actor, the account that made it, the override
    if one was given, the destinations grouped by inbox, each recipient with
    how it was reached, the named collections traversed, and the targets left
    unresolved with the reason.  The rows below a plan are written once and
    never updated.
 -  Planning neither adds the activity to the outbox nor hands anything to
    the queue.
 -  The sender is the activity's `actor`, not an input.  An override changes
    the plan only, never the saved document or its addressing.
 -  A plan is `pending`, `canceled`, `superseded`, or `started`.  Only a
    `pending` plan changes status, and it changes once.  An activity has at
    most one `pending` plan: storing a new one supersedes it.
 -  A plan does not expire.  It stays as evidence after it is canceled,
    superseded, or sent, and a dispatch keeps the plan it confirmed from
    being deleted.
 -  Only the account that made a plan may confirm or cancel it.
 -  Planning stops when the server shuts down, not when its request is
    cancelled.  A plan stopped before it is stored stores nothing and
    supersedes nothing.

### Confirmation

 -  `sendActivity` does not resolve the recipients again.  It checks the
    author's permission to send as the actor again, then delivers the plan's
    revision to the plan's destinations, even when the activity has a newer
    current revision.
 -  A plan with unresolved targets is sent only with
    `proceedWithResolvedSubset`.  The server refuses no unresolved reason on
    its own.  A plan without unresolved targets is sent without the flag,
    even when it has no destination, and its dispatch then has no delivery.
 -  One transaction adds the activity to the outbox, inserts the dispatch,
    and switches the plan to `started` with a conditional update.  A plan is
    therefore used once, and a failed reservation leaves no outbox entry.
 -  An activity has at most one dispatch.  Planning an activity that has one
    fails as `already_dispatched`.  Sending to destinations that failed
    belongs to the manual retry of [#145], and sending a dispatched activity
    to more recipients means copying it into a new activity.
 -  The `idempotencyKey` is unique per account.  The same key for the same
    plan returns the existing dispatch, after checking the permission again,
    and hands nothing to the queue.  The same key for another plan fails as
    `idempotency_key_reused`.  Another key for a started plan fails as
    `plan_started` and carries the existing dispatch.
 -  The dispatch stores only what is decided when the plan is confirmed or
    what a constraint needs: the plan, the activity, the account, the
    idempotency key, the `proceedWithResolvedSubset` given, and the time.
    The activity is copied from the plan so that a unique constraint can
    keep one dispatch per activity, and a composite foreign key to the plan's
    `(id, activity_id, account_id)` keeps the copy from drifting.
 -  No progress is stored on a plan or a dispatch.
    `ActivityDispatch.deliveryCounts` derives it from the latest delivery of
    each destination, as [ADR 0004](./0004-delivery-records-before-the-queue.md)
    describes.
 -  `cancelActivityDeliveryPlan` switches a `pending` plan to `canceled`.  Any
    other status, including `canceled`, is a failure.

### Interface

 -  Plans, destinations, and dispatches are Relay nodes, and every ID that
    names them or an override target is a global ID.  Raw UUIDs stay in the
    database.  The `idempotencyKey` names no resource, so it is a plain UUID.
 -  `sendActivity` answers with the `ActivityDispatch` node, the type a later
    lookup returns.
 -  Every failure is one `ActivityDeliveryFailure` type with a `code`, a
    `message`, and a nullable `dispatch`.  A missing resource and one the
    viewer may not read fail with the same code, except that a plan's author
    who may no longer send as its actor gets that failure, such as
    `not_instance_member`, rather than `plan_not_found`.
 -  Plans, destinations, and dispatches hold recipients named by `bto` and
    `bcc`.  They are read by the rule for delivery contents, applied to the
    sending actor's instance: its local members and administrators, node
    lookups included.  `Resource.deliveryPlans` and `Resource.dispatch` read
    them from the activity; listing the dispatches of an instance is left to
    [#146].

### Stale plans

A plan's snapshot can drift from the remote state.  Nothing compares the two
yet.  A later comparison records the first time it confirmed a difference as
`firstObservedStale` on the plan, treats a timeout as inconclusive, and never
makes the result a condition for sending.


Rationale
---------

The planning step exists so that the recipients and inboxes a developer
confirmed are the ones that receive the activity.  Resolving them again when
sending would let a second fetch decide whether the confirmed plan may be
used: a timeout alone would refuse it, and a changed collection would send to
an audience nobody saw.  A frozen plan delivers what was shown.  The
permission check is the only part repeated at send time, because permission
is not a property of the plan and can be revoked and restored
([first review][freeze-review]).

For the same reason, a newer current revision does not invalidate a plan.  The
plan names the revision it showed, and a composite foreign key keeps that
revision within the activity.  Only a newer plan for the same activity makes a
plan unusable ([second review][revision-review]).  A database trigger keeps a
stored activity to one revision today, so this rule takes effect once
activities can be revised.

Keeping every plan follows from DrFed being a debugging tool.  A canceled or
superseded plan still shows what the server found at the time, and a started
plan holds the only record of why each inbox was chosen.

One pending plan per activity keeps it clear which plan a send would use, and
a partial unique index keeps two concurrent planning requests from leaving
two.  A plan stored by an abandoned request can supersede one that a retry
stored before it, and sending the retry's plan then fails as
`plan_superseded`.  This is accepted: the rule has no exception, both plans
stay on record, and the superseded plan fails instead of being sent wrongly.
Ordering plans by when they started would change both the model and the
federation layers for a rare case ([cancellation note][cancellation-note]).

Planning continues after its request is cancelled because a closed tab or a
dropped connection is not a decision to cancel.  A plan can take long enough
that its page need not stay open, and by then the remote lookups have been
made; a debugging tool keeps what they found.  `cancelActivityDeliveryPlan`
is the explicit cancellation.

The server refuses no unresolved reason, because the developer decides whether
a partial audience serves the test.  Recording `proceedWithResolvedSubset` on
the dispatch shows that sending past unresolved targets was chosen rather than
overlooked.  An empty collection traversed to its end counts as resolved, so a
dispatch with no delivery and no unresolved targets reads as an empty
audience, while one whose plan has unresolved targets reads as a failure to
resolve.  The monitor of [#146] can tell the two apart from the records alone
([first review][freeze-review], [second review][revision-review]).

The idempotency key is scoped to the account because the client chooses it, so
it cannot serve as a secret.  A key unique across accounts would hand one
account's dispatch to another that sent the same key.  A key reused for
another plan fails rather than returning the first dispatch, which would
report a send that never happened for that plan
([dispatch table][dispatch-table]).  A UUID bounds what a client can store
under the key.

Only the plan's author may confirm it, because that account requested the plan
and was shown its recipients.  If another account confirmed it, the dispatch
would name an account that never requested that plan, and the two records
would no longer describe one request.  The reading rule is not narrowed to
the author: DrFed's accounts are test identities rather than separate people,
so the author rule limits who acts on a plan, not who sees it
([federation design][federation-design]).

The dispatch copies only the activity from the plan, so every other fact
about the send has one place.  A status on the dispatch would be an aggregate
stored beside its inputs and could disagree with the delivery records.

The design has costs:

 -  Plans accumulate with no expiry.
 -  The references from plans and dispatches to `accounts` refuse to delete
    an account.  Account deletion does not exist yet, and the schema marks
    these references for review when it is implemented.
 -  A stored actor's inbox can be out of date when the plan is made, and the
    plan does not notice it later.
 -  An activity cannot be sent twice through plans.

Revisit this decision when:

 -  Publishing at commit, through the `reserveDispatch` hook of the local
    write operations, needs a dispatch without a plan.  That path is left to
    [#145].
 -  Account deletion is implemented.
 -  A comparison with the remote state is added, or a stale plan turns out
    to need blocking.
 -  Activities can be revised, which makes the rule of sending the planned
    revision observable.
 -  Developers need to send one activity to a new audience as the same
    activity.

[freeze-review]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7583608292
[revision-review]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7584751891
[cancellation-note]: https://github.com/fedify-dev/drfed/pull/212#pullrequestreview-6389003933
[dispatch-table]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7582652550
[federation-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7587316654


Alternatives considered
-----------------------

 -  *Resolve the recipients again when sending, and refuse on a difference.*
    The first design compared the activity's revision, the membership of each
    collection, and each actor's inboxes at send time, and marked a differing
    plan stale.  It made `sendActivity` depend on the network and counted a
    transient fetch failure as a difference.  It was withdrawn in favor of a
    frozen plan ([first design][first-design], [first review][freeze-review]).
 -  *Invalidate a plan when the activity's current revision changes.*  An
    `invalidated` status with the reasons `superseded` and `revision_changed`
    was reduced to `superseded`, since the plan already names the revision it
    shows ([second review][revision-review]).
 -  *Short-lived plans.*  The API sketch of [#196] allowed a plan to expire.
    A plan without expiry keeps the evidence, and superseding covers a newer
    plan.
 -  *A request identifier unique across accounts.*  It would return one
    account's dispatch to another that sent the same identifier
    ([dispatch table][dispatch-table]).
 -  *Let any account that may send as the actor confirm a plan.*  The
    dispatch would then name an account that never requested the plan
    ([federation design][federation-design]).
 -  *A separate `ActivityDispatchAccepted` result.*  Answering with the
    `ActivityDispatch` node gives a retried request and a later lookup the
    same type ([GraphQL design][graphql-design]).
 -  *Stop planning when its request is cancelled.*  The first implementation
    did, so a client going away stored nothing.  A dropped connection is not
    a decision to cancel, and a debugging tool keeps the lookups it made
    ([cancellation note][cancellation-note]).

[first-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7575666319
[#196]: https://github.com/fedify-dev/drfed/issues/196
[graphql-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7588030743


Discussion history
------------------

 -  [#196] asked for the planning and sending boundary as a part of [#145].
 -  On [#196], the [first design][first-design], the
    [dispatch table][dispatch-table], the [plan tables][plan-tables], the
    [federation design][federation-design], and the
    [GraphQL design][graphql-design] record the proposals, and the
    [first review][freeze-review] and [second review][revision-review] the
    changes asked of them.
 -  [#212] implements the decision and lists where it departs from the
    issue.

[plan-tables]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7584086442
[#212]: https://github.com/fedify-dev/drfed/pull/212
