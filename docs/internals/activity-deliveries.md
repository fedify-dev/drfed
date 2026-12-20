Activity deliveries
===================

Delivery observations describe transport and verification, independently of
ActivityPub resource history. This page connects the model records, Fedify
completion reports and queue workers. The [GraphQL package README]
describes the query fields and who may read them.

[GraphQL package README]: https://github.com/fedify-dev/drfed/tree/main/packages/graphql#activity-deliveries


Activity delivery storage
-------------------------

`activity_deliveries` stores delivery observations separately from ActivityPub
`activities`.  `@drfed/models/activity-delivery` exposes `recordInbound`,
`receiveInbound`, `recordOutbound`, and `settleOutbound`.  `receiveInbound`
marks an `acknowledged` inbound delivery `received` once a queued inbox
listener ran.  An inbound delivery keeps the received
octets in `body` and the request headers in `headers`; `payload` is the body
parsed as JSON, and is SQL `NULL` when it does not parse or holds U+0000 or an
unpaired surrogate, which `jsonb` cannot store.  `error` and `response_body`
are stored with U+FFFD for each U+0000, which text cannot store, so that a
remote response never keeps a delivery from being written.  `created` is when
a request arrived or a delivery started, and `completed` when DrFed answered
the request or the delivery last changed status.

`settleOutbound` settles the most recent pending (`queued` or `failed`)
delivery to an inbox and never changes a `sent`, `permanently_failed`, or
`abandoned` one.  Each attempt that ends is kept in
`activity_delivery_attempts`, so a retry never rewrites the outcome of an
earlier attempt.

`activity_id` links a delivery to the stored activity it carried.
`linkInboundActivity` links an inbound delivery only when it was verified and
answered with 2xx, by the activity IRI it recorded; `recordOutbound` takes the
`activityId` of the activity it sends.  `recordInbound` does not take one, and
a CHECK constraint refuses a linked inbound delivery that is not verified,
`received` or `acknowledged`.  A delivery outlives its activity.
`carried_snapshot` marks an inbound delivery whose payload is the stored
activity's document. `carried_object_snapshot` marks one that also carried the
object as stored with that activity. The object must have been taken from the
activity, or `objects.fetched` must be true and the delivery's `fetched_object`
must match the stored document. That field records what the inbox listener
fetched. Neither record function
takes a mark; `linkInboundActivity` decides both anew on every link, and
`recordFetchedObject` again for a delivery linked before its listener ran, so
that a mark left from a deleted activity never carries over to another stored
under the same IRI.

`activity_delivery_actors` relates a delivery to each local actor it concerns,
as the owner of the inbox, as an addressed recipient, or as the sender, with
one row per delivery and actor.  An addressed actor keeps every way it was
addressed: `addressed_directly` when the activity named the actor itself, and
a row in `activity_delivery_actor_collections` for each addressed collection
it was a member of.  Each row copies the delivery's `created`, by which an
actor's deliveries are ordered.  Both record functions insert these rows in
the same transaction as the delivery.  They record nothing and throw when the
inbox owner, the sender, or an addressed actor is not a local actor of the
delivery's instance. The foreign keys alone do not enforce this instance
membership.

`@drfed/models/key` exposes public-JWK validation, RFC 7638/RFC 8037 SHA-256
thumbprints, and `observeKeyVersion`.  `keys` identifies each exact key IRI;
`key_versions` retains immutable public material per fingerprint.  Returning to
an earlier key reuses its version.  Observation timestamps do not describe
remote rotation times or continuous use.  Deliveries retain referenced versions
with `ON DELETE RESTRICT`, independently of Fedify cache expiry.


Federation observations
-----------------------

Wrap the federation HTTP surface with `createInboundRecorder` from
`@drfed/federation`, passing a federation made by `createFederation` from
the same package and the root origin. The recorder records an inbox `POST` only
if it resolves to a local instance and its request body can be read. Otherwise,
it passes the request to Fedify without recording it. The body need not be
valid JSON. Recording errors are logged without changing the federation
response. The following names are GraphQL fields; the storage section above
uses database column names. A request Fedify throws on is recorded too, with
the exception in `error` and no `statusCode`, and the exception is thrown
again. An inbound delivery exposes:

 -  The request as received: `rawBody` (or `rawBodyBase64` when the body is not
    valid UTF-8), `requestHeaders`, and `requestUrl`. `payload` follows the
    parsing and `jsonb` storage rules above and exposes SQL `NULL` as `null`.
    `cookie` headers are dropped, and `authorization` is kept only for the
    `Signature` scheme.
 -  `inboxUrl`, the canonical IRI of the inbox, however the request spelled its
    host or scheme.
 -  `verificationMechanism` and `verificationResult` summarize Fedify's
    `onRequestFinished()` report, independently of OpenTelemetry sampling.
    DrFed verifies nothing again.  The result is `unattempted` when no
    signature check ran before a preparation or parsing failure, and
    `unobserved` when the report is missing or observation fails.
 -  The report can contain several attempts and keys; the delivery retains
    one representative check.  Root activity evaluations take precedence over
    embedded portable objects.  An authenticating attempt wins, followed by
    the last cryptographically successful evaluation, including an attribution
    refusal, then the last meaningful failed evaluation.  A partly invalid
    proof set remains `invalid_signature` or `key_fetch_error`.
 -  `key_fetch_error` comes from an explicit fetch failure.  `error` includes
    `keyFetchError:` and the HTTP status or the original error's name and
    message, including for cached failures.  A document with no usable key
    that Fedify reports as `invalidSignature` is `invalid_signature`.
 -  A valid signature or proof can still fail authentication.  Linked Data
    Signatures with the wrong owner and Object Integrity Proofs with uncovered
    attributions remain `verified` with `status` `rejected`.  `error` records
    Fedify's attribution, ownership, nonce or proof-policy reason.  Other
    refusals and processing failures use the completion report's reason;
    exceptions retain the original thrown value's description.
 -  `verificationKey` is the actual successful key of the selected check, or
    its last tried key on failure, including when refreshing a cached key
    fails.  The stored key history uses the key snapshot's ID, falling back to
    a valid declared key ID when the snapshot has none.  `signedKeyIri` is the
    HTTP signature's declaration, preferring the successful check when several
    HTTP signatures were evaluated.  It may differ from the history ID or refer
    to a mechanism that did not authenticate the request.  Malformed
    declarations remain in the raw request.
 -  `status`, which follows the response Fedify gave: `received` when the inbox
    listener ran, `acknowledged` when the request was answered 2xx without it
    (a duplicate, for instance), `rejected` when a verified activity was
    refused or its handling threw, and `unverified` otherwise.  With an inbox
    queue, a delivery is
    `acknowledged` when the request is answered and becomes `received` once the
    queue worker runs the listener; the queued message carries its delivery ID.

`deliverActivity`, also from `@drfed/federation`, is the outbound entry point
for explicit recipients once local actor keys are available.  It removes
`bto` and `bcc` before delivery, records one row per destination inbox with
every recipient sharing it in `recipientIris`, and settles each delivery
independently.  A recipient without an ID or an inbox is left out, because
Fedify does not deliver to it. The recorded `payload` is the document before
signing.  `attempts` keeps every attempt that ended, with the status the remote
inbox answered, read from the responses `fetch()` publishes on
`diagnostics_channel`, and the causes of network errors.  When the inbox
redirects a delivery, the status is the one the redirects ended with, whether
Fedify followed them, as it does when it signs the request, or `fetch()` did.
With a message queue, `createFederation` observes Fedify's outbox worker, and
each queued message carries the delivery it belongs to.  A delivery becomes
`sent` when Fedify reports `activitypub.activity.sent` for its inbox, stays
`failed` while it is retried, and ends `permanently_failed`, or `abandoned`
when Fedify measures it abandoned after its retries ran out.  A delivery Fedify
returns from without sending to the inbox, or without enqueuing a message to
it, is `permanently_failed` with no attempt, since Fedify makes none.  A
message that could not be enqueued leaves its delivery `failed` with the error
and no attempt, since nothing reached the inbox.  The
queue is handed to Fedify as one without native retries, so that every retry
follows Fedify's policy and is recorded.  Activity resources and delivery
observations have separate lifetimes; see
[resource revisions](resource-revisions.md) for retained resource history.

URL fields hold only values that parse as URLs, and no text field holds
U+0000; anything else a remote server sent stays in `rawBody` and
`requestHeaders`, and in `payload` when `jsonb` can store it. `responseBody`
exposes the sanitized `response_body` column described above. Deliveries are
ordered by `created`.


Delivery plans and dispatches
-----------------------------

Sending a saved activity takes two steps, so that the recipients are seen
before anything leaves the server.
[ADR 0001](../adr/0001-confirmed-delivery-plans.md) records why a plan is
frozen and an activity is dispatched once.

`planDelivery` reads the addressing of the activity's current revision, or an
override of actors, collections, and followers for that plan only.  The
caller says which override targets are unavailable; GraphQL refuses a resource
the viewer may not read and a collection outside the resource lists of the
sender's instance.  The override's targets are looked up with one bind
parameter each, so an override that names more targets than the database
driver sends in one query fails as `parameter_limit_exceeded`, and planning
stores nothing.  DrFed sets no limit of its own, so the driver's limit
applies as it is.  Stored
actors and local collections are read from the database, and the rest is
fetched with the sender's key.  Nothing fetched is stored.  A fetched document
is read only up to 1 MiB of JSON text, since a debugging tool needs no more and
processing it as JSON-LD costs about three seconds a 12 MiB collection; a
larger one is unresolved as `limit_exceeded`.  Fedify has already received such
a document, up to its own 16 MiB, before DrFed can refuse it.  One plan makes
at most 64 collection requests and looks at most at 1,000 actors; what is left
is recorded as unresolved with the reason.  A collection is read up to 1,000
items: one with items, pages, or rows left after them is unresolved, and the
members read before it stopped stay recipients.  A collection page named as a
target gives its own items, and its `next` is not followed.  A collection that
lists embedded items without an `id` is unresolved as `not_enumerable`, with
their number in the error.  The plan keeps the revision, the destinations and
their recipients, the collections traversed, and the unresolved targets, none
of which changes afterwards.  Each named collection traversed keeps the
recipients it reached, the distinct item IRIs it listed, and the `totalItems`
its document declared, or none when the declared value is not an integer from 0
to 2147483647, the largest a 32-bit column and a GraphQL `Int` hold, for a
local collection, whose declaration is not read, and for a collection page,
whose `totalItems` counts the collection it is part of; the two
counts may differ in either direction, so both are kept as evidence, and a
difference does not stop the plan from being sent.  Collections reached through
a named one have no entry of their own.  An activity has at most one `pending`
plan: a new one supersedes it.  The plan is stored in a transaction that checks
the principal's permission to send as the actor again, locking the actor and
permission rows, then locks the pending plan `FOR UPDATE`, as a confirmation
locks them, and looks for a dispatch again, so that a permission revoked while
the plan was resolved stores nothing, and an activity sent meanwhile fails as
`already_dispatched` instead of leaving a plan nobody can send.  The caller
passes `unreadableRevisions`, and an activity whose current revision the
principal may not read fails as `activity_not_found` before its document is
read.  When the `signal` the caller passes aborts before the plan is written,
up to the moment that transaction holds the pending plan, `planDelivery`
rejects with its reason and stores and supersedes nothing; an abort after that
is the same as a lost response.  GraphQL passes the signal of the server's
shutdown alone, so a plan whose request is cancelled, as when its client goes
away, is still made and stored.  Such a plan supersedes one a retry stored
before it, and sending the retry's plan then fails as `plan_superseded`.

Each recipient is delivered through its shared inbox only when it declares
one and the delivered document shows the receiving server that it is a
recipient: the document names the actor in `to`, `cc`, or `audience`, or the
actor was listed by the sender's followers collection and the document names
that collection there.  A server receiving at a shared inbox finds whom the
activity is for in those properties alone, since `bto` and `bcc` are removed
before sending, so an actor named only blindly, reached through any other
collection, or named only by an override goes to its own inbox, where the
inbox itself names the recipient.  An override never makes a recipient
visible; only the document does.  An actor reached several ways uses the
shared inbox if any way is visible.  A stored local actor declares the shared
inbox of its instance, as it does when served.  Only an HTTP(S) inbox is
used, since an activity is delivered by an HTTP POST.  ActivityPub requires
every actor to have its own inbox and makes the shared one optional, so an
actor without an HTTP(S) inbox of its own is unresolved as `no_inbox` even
when it declares a shared inbox.
[ADR 0002](../adr/0002-bounded-recipient-resolution.md) records why recipients
are resolved within these bounds and their inboxes chosen this way.

`confirmDeliveryPlan` checks the author, the permission, and the status of the
plan, in that order, then adds the activity to the sender's outbox and
reserves a dispatch in one transaction.  An activity is dispatched once.  The
same idempotency key for the same plan returns the existing dispatch, after
checking the permission again.  Another account that may not read the plan,
as the caller's `readablePlan` tells, gets `plan_not_found`, as for a plan
that does not exist; one that may read it gets `not_plan_author`.  The author
is checked for permission before the plan's status, so an author whose
permission is gone learns that rather than the status.
`cancelDeliveryPlan` checks in the same order, and checks the permission and
cancels the plan in one transaction that takes the same locks, so that a
permission revoked meanwhile cancels nothing.

The activity is sent as Fedify serializes it, from the properties its
vocabulary knows, so `toSendableActivity` first writes the expanded properties
of the document's root back onto the parsed activity with Fedify's
`withRawProperty`.  Fedify then publishes the properties it has no accessor
for, and decodes the ones it knows together with the unknown properties of the
objects they embed, at any depth.  What a receiving inbox reads means what the
saved document means, without `bto` and `bcc`, but it is not the saved text:
unknown properties are spelled with full IRIs, the `@context` is Fedify's, and
known values are written Fedify's way, such as a time in UTC.  Two things
are not sent: a term no context defines, which expands to a blank node
identifier Fedify refuses as a property, and a type Fedify does not know beside
one it knows.  A property Fedify refuses to decode is logged under
`["drfed", "federation", "delivery-plan"]` and sent only as Fedify parsed it,
so one Fedify does not know is left out.  When
the document cannot be expanded offline, or does not expand to one root, no
extension property is sent, which is logged there too.  The `payload` of a
delivery holds the document as it was serialized before Fedify signed it, and
stays when the hand-over fails.
[ADR 0003](../adr/0003-sending-documents-through-fedify.md) records why.

`deliverDispatch` records one delivery per destination, under a lock of the
destination, and hands it to the queue or sends it.  It is called once, for a
reservation that answered `reserved: true`: a `queued` or `failed` delivery is
handed over again under the same record so that recovery can reuse it, and
overlapping calls for one dispatch would enqueue it more than once.  The
status of a destination is that of its latest delivery.  A delivery is
recorded as `queued` before its message is enqueued, and `enqueued` is set once
the queue has it; `countDestinationDeliveries` counts a `queued` delivery
without `enqueued` as `reserved`, like a destination without a delivery, since
no hand-over is recorded for it.  Either the process stopped before enqueuing
it, or writing `enqueued` failed after enqueuing it, which `noteEnqueued` only
logs; then the message is in the queue, and the destination counts as
`reserved` until an attempt ends.  Recovery reads the queue, not `enqueued`, so
this alone does not hand the message over twice.  `recoverDispatches` runs at
startup and tries to hand over again, under the same delivery, destinations
without a delivery and those whose latest delivery is `queued` or `failed` with
no message waiting in the outbox queue.  A hand-over that fails is logged, and
the server starts anyway, leaving the destination for the next start.
`listWaitingDeliveries` reads the
deliveries waiting in the table of `@fedify/postgres`'s queue; the in-process
queue of PGlite holds none after a restart.  That queue deletes a message
before handling it, so the server reads the table and recovers before its
outbox worker starts; this relies on a single server per database.  The worker
starts only once the server listens, because deliveries to its own instances
and the key fetches of remote inboxes need it.  A delivery whose worker stopped
after sending and before settling it is sent again.
[ADR 0004](../adr/0004-delivery-records-before-the-queue.md) records why a
delivery is recorded before the queue takes it and why recovery reads the
queue table.

The document is sent from the revision the plan kept, without `bto` and `bcc`.
To see what was to be sent, read `ActivityDelivery.payload` of the
destination, which holds the document before signing, not the revision, since
the two are spelled differently.

The [inbox persistence path](inbox-persistence.md) stores accepted resources.
A delivery link alone does not prove that its payload matches a retained
snapshot; the receipt marks above preserve that distinction.
Shutdown must drain listeners and workers before closing their database; see
[runtime lifecycle](runtime-lifecycle.md).
