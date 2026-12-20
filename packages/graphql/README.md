@drfed/graphql
==============

GraphQL server for [DrFed], built with [Pothos] and [GraphQL Yoga].  Exposes
a Relay-compatible schema backed by Drizzle ORM.

[DrFed]: https://drfed.org/
[Pothos]: https://pothos-graphql.dev/
[GraphQL Yoga]: https://the-guild.dev/graphql/yoga-server


Scalars
-------

| Scalar     | Description               |
| ---------- | ------------------------- |
| `DateTime` | ISO 8601 timestamp        |
| `Email`    | Normalized e-mail address |
| `UUID`     | RFC 4122 UUID             |


Usage
-----

~~~~ ts
import createFederation from "@drfed/federation";
import { createYogaServer } from "@drfed/graphql";

const federation = await createFederation(db, { kv });
const yoga = createYogaServer(db, federation, {
  rootOrigin,
  loginOrigins: new Set(["https://drfed.example.com"]),
});
// For a dedicated GraphQL listener; the application CLI owns combined routing.
serve({ fetch: yoga.fetch });
~~~~

`createFederation`, from [`@drfed/federation`], builds a Fedify `Federation`
with every DrFed dispatcher registered.  `createYogaServer` accepts a Drizzle
database instance, that federation, and server options, and returns a GraphQL
Yoga server ready to handle HTTP requests.  The federation is stored in the
resolver context as is; `createYogaServer` never registers anything on it.

The installed `drfed-server` routes only the exact `/graphql` path to Yoga.
Combined mode injects `yoga.fetch` directly into the web runtime; `drfed-web`
uses a configured backend origin over HTTP. Both bridges promote only a
validated session token to Bearer authentication. Federation requests never
fall back to GraphQL or the frontend. See the
[CLI documentation](../drfed/README.md) for combined and `--no-web` deployments.

[`@drfed/federation`]: https://github.com/fedify-dev/drfed/tree/main/packages/federation


Reading activities and objects
------------------------------

Activities and objects of local actors are readable by anyone, whatever their
addressing, since they are what DrFed's users make to debug with.  What
remote actors sent is an inbox's content, which [ActivityPub] filters by the
requester's permission (section 5.2) and opens without authentication only
when addressed to the public (section 5.6):

 -  An activity of a remote actor is readable when it is addressed to the
    public, or by an accepted member of a local instance that received it,
    i.e. one of whose accepted inbound deliveries is linked to it and carried
    it as stored.  A delivery of the same activity IRI with other contents
    stays linked for debugging, but grants nothing.
 -  An object of a remote actor is readable when it is addressed to the
    public, when the activity it was received in is, or by an accepted member
    of a local instance that received that activity and the object as stored
    with it.  When the object was fetched apart from the activity, only a
    delivery whose inbox listener fetched it as stored received it so, since
    it may differ from fetch to fetch.
 -  Administrators read everything.

`as:Public` and `Public` count as the public as well as its full IRI.  What the
viewer may not read is left out as if it did not exist: `node` and `nodes`
return null for it, as does `Resource.detail`, and `Actor.objects`,
`Object.activities`, and `Collection.items` leave it out before paging, so
that neither cursors nor `totalCount` tell of it.  A `Resource`, which a
history is read through, is returned by `node`, `Activity.object`, and the
`resource` of relations and recipients also when the viewer may read any of
its revisions; see below.

[ActivityPub]: https://www.w3.org/TR/activitypub/


Resource revisions
------------------

`Resource.currentRevision` and `Resource.revisions`, newest first, return the
saved revisions of any resource, including those saved without legacy
details; `node` and `nodes` look up a `ResourceRevision` by its ID.
`ResourceRevision.document` is the saved JSON as is, and `root` describes it
by meaning: each `DocumentNode`, the root or one embedded at any depth, has
its type IRI, its own `id` or `href`, its relations and recipients in source
order, and its custom extension properties.  A relation or recipient names
the resource currently registered under its IRI, opened as
`Activity.object` is, while `node` keeps the embedded value as saved.  When
the validator cannot read the document, `interpreted` is false and
`diagnostics` tell why.

Each revision is read by evidence of its own: anyone reads local revisions,
blind recipients included, and revisions addressed to the public; members of
a local instance read what a delivery to it carried; and a revision without
such evidence is readable only while it is current and its resource is, as
above.  A `Resource` with a revision the viewer may read is found even when
its current state is restricted, while its typed details stay hidden.
Where a revision's embedded documents came from never hides it.
Deletion hides no revision by itself, while `Resource.detail` and the other
existing fields keep hiding what was deleted; `Actor.objects` lists deleted
objects, with `Object.deleted`, only when its filter sets `includeDeleted`.
`Resource.revision(sequence:)` returns one revision by its sequence.
`DocumentNode.source` names the revision an embedded document came from,
whether it keeps that revision's contents or was derived from it, and whether
that revision is still current, superseded, or deleted; it is null when the
viewer may not read the source revision, and nothing else of the document
changes.  See [resource revision internals].

`unreadableRevisions(viewer, ids)` in `@drfed/graphql/readable` tells which
revisions a viewer may not read by the same rule.  Pass
`unreadableSources(db, accountId)` to `previewLocalWrite()` and
`commitLocalWrite()` of `@drfed/federation/local-write`, which check that a
writer declares as sources only revisions they may read; in a commit, it locks
the rows the rule reads until the commit ends.

[resource revision internals]: https://drfed.org/internals/resource-revisions#graphql-reads


Instance resource browsing and search
-------------------------------------

On `LocalInstance`, `activities`, `objects`, and `collections` list readable
resources associated with that instance, newest by registration time. They
accept `filter`, `first`, and `after`. Use `pageInfo.endCursor` to continue
with the same list and filter. `resource(id:)` and `resourceByIri(iri:)`
return `null` for resources outside the instance or unavailable to the viewer.
An IRI lookup does not fetch anything from the network.

`searchObjects` takes a typed expression and an inclusive `asOf` cutoff.
DrFed first selects the highest revision sequence evidenced in the
instance by that cutoff, using storage time for local revisions and
receipt time for inbound revisions. It then checks readability and
matches the expression against the selected revision's expanded document.
It does not fall back if that revision is unreadable, deleted, unavailable,
missing a successful expansion, or doesn't match. Each hit returns the
exact `revision` that matched. Keep the instance, expression, and cutoff
unchanged when paging.

~~~~ graphql
query SearchNotes($slug: String!, $asOf: DateTime!, $after: String) {
  localInstanceBySlug(slug: $slug) {
    searchObjects(
      expression: {
        contains: {
          path: ["https://www.w3.org/ns/activitystreams#content"]
          text: "hello world"
        }
      }
      asOf: $asOf
      first: 20
      after: $after
    ) {
      totalCount
      pageInfo { endCursor hasNextPage }
      edges { node { revision { sequence resource { id iri } } } }
    }
  }
}
~~~~

These fields require instance membership or site administrator access.
Administrators do not need membership, but results are still limited to
the selected instance. `resourceEvidence(id:)` reports whether the
resource is owned locally and, if available, the latest readable inbound
delivery and the sequence it preserved. `activityDelivery(id:)` reads
the delivery separately.


Login mail and shutdown
-----------------------

`loginByEmail` returns a challenge ID for both known and unknown accounts.
A failed mail receipt or a provider exception keeps this response unchanged;
operators receive a fixed outcome diagnostic without provider error text or
message IDs. Users can request another link if mail does not arrive.

For shutdown integration when embedding Yoga, see
[runtime ownership](#runtime-ownership).


Sending activities
------------------

`planActivityDelivery` returns who a saved activity would be delivered to,
without sending anything.  A plan is stored even when its request is
cancelled; only the server shutting down before then stores and supersedes
nothing.  A recipient's destination is its shared inbox,
with `viaSharedInbox`, only when the sent document names the recipient, or the
sender's followers collection that listed it, in `to`, `cc`, or `audience`;
otherwise it is the recipient's own inbox.  Each of its `resolvedCollections`
shows `itemCount`, the items the collection listed, next to
`declaredTotalItems`, the `totalItems` it declared, since the two may differ.
`sendActivity` sends a `pending` plan once, taking an `idempotencyKey` that
makes a retry safe and `proceedWithResolvedSubset` when the plan has unresolved
targets, and `cancelActivityDeliveryPlan` cancels it.  A retry with the same
key returns the dispatch and hands nothing over; the server tries to hand over
what the first request did not when it next starts, and logs a hand-over that
fails then, leaving it for the start after.  Failures are
`ActivityDeliveryFailure`, whose `code` tells them apart.
`ActivityDispatch.deliveryCounts` counts the destinations by the status of
their latest delivery.  A destination whose latest delivery is `queued` with
no `enqueued` time has no recorded hand-over to the queue, so it counts as
`reserved`, like one without a delivery.  Either the server stopped before
enqueuing it, or it enqueued it but could not record when; then the message is
in the queue, and the destination counts as `reserved` until an attempt ends.
`Resource.deliveryPlans` and
`Resource.dispatch` read them back.  Only members of the sending actor's
instance and site administrators read plans and dispatches, which hold blind
recipients, and only the account that made a plan may send or cancel it.  A
plan the viewer did not make and may not read fails as `plan_not_found`, like
one that does not exist, and an activity whose current revision the viewer may
not read fails as `activity_not_found`. An override takes stored actors the
viewer may read and collections from the resource lists of the sending actor's
instance; any other resource fails as `override_target_unavailable`, and an
ID that is malformed or names another type of node fails as `invalid_request`.
An override that names more targets than the database driver can look up at
once fails as `parameter_limit_exceeded`, and no plan is stored.  Sending
checks again that the plan's author may send as its actor, even for a retry
with the same `idempotencyKey`; an author who no longer may gets that failure,
such as `not_instance_member`, rather than `plan_not_found`.


Activity deliveries
-------------------

`Instance.activityDeliveries` and `Actor.activityDeliveries` expose delivery
observations, newest first, with direction, status, and type filters.  Only
accepted local instance members and site administrators can read them,
including through Relay node IDs.  `Actor.activityDeliveries` lists the
deliveries that arrived at the actor's inbox, that the actor sent, and that are
addressed to the actor through any inbox, the shared one included.  Addressing
through a collection counts as far as DrFed has stored the collection's
members.  Each of its edges tells how the delivery concerns the actor:
`inboxOwner`, `sender`, `addressed`, `addressedDirectly` when the activity
named the actor itself, and `viaCollections`, every addressed collection the
actor was a member of when the delivery arrived, so that a shared-inbox
delivery, whose `actor` is null, still explains why it is in the actor's feed.
`ActivityDelivery.attempts` is a connection, oldest attempt first.

`ActivityDelivery.activity` is the stored activity a delivery is linked to,
and `Activity.deliveries` lists an activity's deliveries, newest first.  Since
one activity's deliveries span instances, `Activity.deliveries` leaves out,
before paging, those of instances the viewer may not read, rather than failing
on them.

`KeyVersion.firstSeen` and `lastSeen` are DrFed observation times, not remote
rotation times or evidence of continuous use.  `Key` and `KeyVersion` hold
public material only and are readable by any authenticated viewer.

Recording requires the federation recorder and outbound delivery wrapper. See
[activity delivery internals] for the raw request fields,
verification and status semantics, key observations, and queued delivery
attempts. The [inbox persistence internals]
explain how accepted deliveries acquire stored resources.

[activity delivery internals]: https://drfed.org/internals/activity-deliveries
[inbox persistence internals]: https://drfed.org/internals/inbox-persistence


Moved exports
-------------

The ActivityPub code that used to live in this package moved to
[`@drfed/federation`], which does not depend on GraphQL:

| Previous import                                        | Replacement                           |
| ------------------------------------------------------ | ------------------------------------- |
| `@drfed/graphql/federation` (factory functions)        | `@drfed/federation`                   |
| `@drfed/graphql/federation` (selections, serializers)  | `@drfed/federation/object`            |
| `@drfed/graphql/origin`                                | `@drfed/federation/origin`            |
| `@drfed/graphql/activity-delivery` (runtime functions) | `@drfed/federation/activity-delivery` |

`@drfed/graphql/activity-delivery` now holds only the GraphQL types for
activity deliveries.


Generating the schema
---------------------

Run `mise run generate:graphql-schema --output-file schema.graphql` from the
repository root.  This task builds models, federation, and GraphQL through
`build:backend`, then imports the built schema directly.  It does not build
the application CLI or frontend, so frontend compilation can use it without
creating a dependency cycle.  Omitting `--output-file` writes to stdout.

The installed `drfed-server --generate-graphql-schema` option remains available
for users who need the schema from their installed version.


Runtime ownership
-----------------

When embedding `createYogaServer()`, pass `shutdownSignal` and `trackOperation`
if the runtime closes database or mail resources on shutdown. Cancellation
alone does not mean resolver work has stopped. See [runtime lifecycle internals]
for context loading, resolver tracking, the callback contract and draining
order.

[runtime lifecycle internals]: https://drfed.org/internals/runtime-lifecycle
