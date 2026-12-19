Local writes
============

This page is for contributors writing editors, mutations or delivery code that
save local resources. It describes the common write operations in
`@drfed/federation/local-write` and the contracts their callers must keep.

The operations build on [resource revisions](resource-revisions.md) for
storage and on the shared validator in `@drfed/models/document` for document
checks. The decisions they implement are recorded on [#149] and in its
[follow-up for #152].

[#149]: https://github.com/fedify-dev/drfed/issues/149
[follow-up for #152]: https://github.com/fedify-dev/drfed/issues/149#issuecomment-6569025455


Operations
----------

| Operation | What a commit does                                                                                       | Outbox                    |
| --------- | -------------------------------------------------------------------------------------------------------- | ------------------------- |
| `create`  | Saves new resources: an object alone, an activity, or an activity with new nested objects or activities. | Only with `publish: true` |
| `edit`    | Appends a current object's new version and saves a generated `Update` embedding it.                      | The `Update`              |
| `delete`  | Appends a whiteout for a current object and saves a generated `Delete` that refers to it.                | The `Delete`              |

Saving never delivers anything. An activity saved without `publish` is a
committed, immutable resource with its own IRI that stays out of the outbox and
federation reads; sending it later belongs to #145. It is not a draft: drafts
(#144) are private, recoverable and possibly invalid working state and never
resources. Manually composed `Update` or `Delete` activities are ordinary
`create` saves and never change current state.

Publishing, editing and deleting require `reserveDispatch`, a callback that
runs inside the write's transaction after every other write. It may only
persist in that transaction, for example a durable dispatch reservation, and it
rolls the whole write back by throwing. The operations refuse to run without
it, so no GraphQL mutation exposes them until #145 supplies the reservation.


Preview and commit
------------------

~~~~ ts
import {
  commitLocalWrite,
  previewLocalWrite,
} from "@drfed/federation/local-write";

const env = { db, federation, rootOrigin, previewKey };
const principal = { accountId: account.id }; // from authentication only
const request = {
  operation: "create",
  actorId,
  document: { type: "Create", object: { type: "Note", content: "Hi" } },
  resources: [
    { path: [], kind: "activity" },
    { path: ["object"], kind: "object", representation: "reference" },
  ],
} as const;

const preview = await previewLocalWrite(env, principal, request);
// Show preview.preview.changes and resources; on approval:
const outcome = await commitLocalWrite(env, principal, request, {
  previewToken: preview.ok ? preview.preview.token : "",
});
~~~~

A preview checks permission and the document and returns every value the
server adds, including new IRIs, timestamps and generated activities, as
`changes` and complete saved `resources`. It writes nothing and holds no lock.
Its token is an HMAC over the account, a digest of the canonical request and
the allocated values, valid for an hour. `previewKey` is a `CryptoKey` for
HMAC-SHA256; a random key kept in memory per server process is enough, since a
restart only makes outstanding previews stale.

A commit requires a matching, unexpired token and saves exactly its values. It
locks the acting actor row, then reads permission in a later statement, so a
membership revoked while it waited is seen. It locks the member's membership
and the instance's local row `FOR SHARE` and decides by the rows it locked,
since a row deleted and inserted again while the lock waited is skipped rather
than locked. It then locks the canonical resources of the declared sources
`FOR SHARE` and the object it edits or deletes, all in ID order, and checks the
declared sources in the same transaction, so a revocation, an expiry change or
a change to a source's readability waits until the commit ends instead of
landing between the check and the save. Revision writers lock a resource's
canonical row first, so a writer of a source waits at its first lock instead of
in a cycle with the check. It prepares the document again under those locks,
registers every IRI it may need once in sorted order, locks the resources it
writes in IRI order, and writes in one transaction. Failures after the first
write throw out of the transaction; nothing partial is left. A replayed token
finds its resources already saved (`resource_conflict`) or the object already
changed (`revision_conflict`). A commit PostgreSQL aborts to break a deadlock
with another transaction fails with `concurrent_write` instead, since nothing
is wrong with its preview; committing the same preview again may succeed.

| Error                   | Meaning                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `invalid_request`       | Malformed request or resource descriptors, or a missing token or reservation.                 |
| `invalid_document`      | Validator, authority or server-owned-field diagnostics at submitted paths.                    |
| `actor_not_found`       | No actor has the ID.                                                                          |
| `actor_not_local`       | The actor is not an actor of a local instance.                                                |
| `actor_deleted`         | The actor was deleted.                                                                        |
| `not_instance_member`   | The account is not a member of the actor's instance.                                          |
| `membership_pending`    | The account's membership of the actor's instance is not accepted yet.                         |
| `instance_expired`      | The actor's instance has expired.                                                             |
| `invalid_instance_host` | The stored instance host cannot be parsed by this server.                                     |
| `stale_preview`         | The token is invalid, expired, or for another account or request.                             |
| `revision_conflict`     | The object's current revision is not the expected one.                                        |
| `resource_conflict`     | The resources were already saved, or an IRI is another kind.                                  |
| `concurrent_write`      | PostgreSQL aborted the commit to break a deadlock; the same preview may be committed again.   |
| `unsupported_edit`      | The object is deleted, not the actor's, changes type, or cannot be kept in step (see below).  |
| `source_unavailable`    | A declared source is missing, not a snapshot of its document, or one the member may not read. |

Each refusal to write as an actor names its own cause.  Actors are public
ActivityPub resources, so one code for every cause would hide nothing, while a
developer could not tell an expired instance or a pending membership from a
wrong ID.  The causes are checked in the order of the table, so an instance's
expiry, which only its accepted members may read, is told only to them.
`createObject` still answers `ActorNotFound` for all of them.


Identity and documents
----------------------

New resources get UUIDv7 IRIs from Fedify's router: objects at
`/users/{actor}/{id}`, `Create` at `/ap/creates/{id}`, and every other activity
at `/ap/activities/{id}`, where [federation reads](federation-reads.md) serve
them. A new resource's `id`, its author (`actor` for an activity,
`attributedTo` for an object) and `published` are server-owned values given to
`prepareDocument()`; a submitted conflicting value is a
`server_owned_field_conflict`, never silently replaced. An edit owns `id`,
`attributedTo` and `updated`, and keeps the current `published`; an object
without one cannot gain one.

Every other identity claim is checked by meaning, through
`describeDocument()`, so aliases, full-IRI keys, `@id` aliases and compact IRIs
cannot hide it, also in the node objects of extension values, which
[federation reads](federation-reads.md) serve as well. An `actor` or
`attributedTo` value on a DrFed instance host, including the `id` of a document
or the `href` of a `Link` embedded there, and the `href` of a `Link` embedded
elsewhere with the `id` a value names, must be an actor of the acting actor's
instance, and an `id` there must be a registered resource of a known
kind or one this write allocates. An IRI registered only because a document
addressed or referred to it has the `unknown` kind and does not count. Other
values are `unauthorized_local_identity` at their source paths. Off DrFed
instance hosts, following [ADR 0002](../adr/0002-remote-identity-claims.md),
an actor claim is allowed only in a document whose `id` is a registered
resource of a known kind, so that embedding a copy of a received document
stays possible while a new document cannot speak for someone else; other
claims are `unauthorized_remote_identity`. The remote `id` of an embedded
document that states more than its `id` and types, other than a `Link`, must
be a registered resource of a known kind, or it is an
`unknown_remote_resource`.
All three reasons are in the `authority` category of an `invalid_document`
failure. Plain references, such as `object` or `target` IRIs, never request a
write and are never fetched or modified.

Resource descriptors name the root, `[]`, and optionally embedded documents
reached through `object`, `target`, `origin`, `result` or `instrument` of
another new resource. `kind: "activity"` needs an activity type;
`kind: "object"` needs a non-activity, non-actor, non-collection, non-`Link`
type, or a `Question`. A nested resource is saved as its own document stating
the context it inherited, including the implicit ActivityStreams context. Its
parent keeps it embedded, as submitted, or refers to it by IRI with
`representation: "reference"`; both are reported as changes.

Each saved document gets revision addressing and a current `addressing` index
from its semantic `to`, `cc`, `bto`, `bcc` and `audience`, each value at its
source position: IRIs as resolved, embedded documents by `id`, `Link` values by
`href`, also written as a list of one value, and anonymous values without a row.
Relations index `actor`, `object`, `target`, `origin`, `result`, `instrument`
and `attributedTo`. Both indexes come from `interpretDocument()` in
`@drfed/federation/document`, which GraphQL reads use too. A document that
spells one of these properties in several ways is refused, since its index
would otherwise leave occurrences out. Indexes stay `partial`; the documents
remain authoritative.


Embedded document sources
-------------------------

Every saved document records, for each embedded document with an `id`, the
revision it came from when the server knows it, as
[resource revisions](resource-revisions.md#embedded-document-sources)
describe.  `Link` values and anonymous documents get no source.  The source is
found in this order:

1.  A resource saved earlier in the same write, such as a nested new resource
    kept embedded.  When the embedded document keeps that resource's new
    revision, the documents it embeds take the sources recorded for that
    revision at their own paths.

2.  A source the request declares for the embedded document's submitted path:

    ~~~~ ts
    const request = {
      operation: "create",
      actorId,
      document: { type: "Like", object: changedNote },
      resources: [{ path: [], kind: "activity" }],
      sources: [{ path: ["object"], revisionId: loadedRevisionId }],
    } as const;
    ~~~~

    An editor declares the revision it loaded a document from, so that a
    changed copy keeps its source.  Both `create` and `edit` accept `sources`,
    and the preview token binds them.  Each path must name an embedded document
    with an `id` that is neither a new resource of the write nor the object
    an edit changes, since a source is a revision of another resource;
    otherwise the request is `invalid_request`.  Its revision must be a
    snapshot of the resource registered under that `id` that the member may
    read; otherwise the write fails with `source_unavailable`, with a
    diagnostic at the declared path.  A missing revision and one the member
    may not read fail alike, so the error tells nothing of revisions the
    member may not read.

    The local write operations do not decide who may read a revision.  The
    caller passes `unreadableRevisions(ids, tx)` in the options of both
    `previewLocalWrite()` and `commitLocalWrite()`, which check the declared
    revisions again, since the member's access may change after the
    preview.  A preview passes no transaction, and the check locks nothing.
    A commit passes its transaction after locking the acting actor; the check
    reads through it and locks the rows it decides by, so that a change to
    them waits for the commit.  GraphQL's rule is
    `unreadableSources(db, accountId)` in `@drfed/graphql/readable`, which
    reads the account as stored and, in a commit, locks `FOR SHARE` the
    account row, its `instance_members` rows, the canonical `resources`,
    legacy typed, and `resource_heads` rows of the sources' resources, in
    the order revision writers lock them, and then the inbound
    `activity_deliveries` rows whose receipts or carried marks may open a
    source.  It decides memberships by the rows it locked, and counts
    evidence only from the deliveries it locked:

    ~~~~ ts
    const access = {
      unreadableRevisions: unreadableSources(db, principal.accountId),
    };
    await previewLocalWrite(env, principal, request, access);
    ~~~~

    A request that declares sources without the check is `invalid_request`.

A generated `Update` or `Delete` takes its sources only from the revision
it carries, never from an IRI.  The `Update` records the version it embeds
under `object`, and when it keeps the version, the sources recorded for the
version at the same paths beneath it, so an older copy of the object inside
the version keeps its unknown source.  The addressing an `Update` copies from
the version, and a `Delete` from the last version, takes the sources
recorded for that version under the same keys.

Any other embedded document has an unknown source, even when it equals a
stored revision of the resource under its `id`: the server never guesses a
source from an IRI.  A pasted document and a loaded one declared as its
source therefore differ only in `DocumentNode.source`.

An embedded document is a `snapshot` of its source when its effective context
equals the source document's and its JSON, apart from the `@context` key,
equals the source document's, whatever the order of object keys.  Otherwise it
is `derived`.  The comparison is strict: a document that means the same but is
written differently, such as with a compact IRI expanded or under another
context, reads as derived, never the reverse.  Previews and commit results
do not report sources: a writer could otherwise learn whether a guessed
document equals a revision they may not read.  Writes through
`createLegacyObject()` record no sources.


Edits and deletions
-------------------

An edit takes the complete new version and the revision it was made from. The
loaded document can be resubmitted with changes: its own `updated` value is
replaced instead of conflicting. The generated `Update` embeds the new version
without its context, keeps that context at its root, and copies the version's
addressing as written, blind recipients included in protected storage.
Earlier activities keep the versions they embedded, and IRI-only references
stay references.

A deletion appends a whiteout and keeps the object's current addressing, which
describes the last content. The generated `Delete` refers to the object by IRI
and copies the last version's addressing under its context.

Resources created by the common write have revisions only, so GraphQL
`Resource.detail` ignores them; `Resource.currentRevision` and
`Resource.revisions` read them, as [resource
revisions](resource-revisions.md#graphql-reads) describe, and federation reads
serve their documents. Objects created
by the `createObject` mutation also have legacy typed rows that serving reads;
`writeTypedResourceRevision()` keeps those rows in step. Before writing, the
served columns must agree with the current revision, or the object is refused
as drifted. An edited version must fit the typed columns without loss: a `Note`
or `Article` with non-blank `content`, an optional single-language
`contentMap`, an explicit `sensitive`, plain strings and standard spellings.
The legacy serializer's Fedify context, which the validator cannot read
offline, is replaced by
`["https://www.w3.org/ns/activitystreams", { "sensitive": "as:sensitive" }]` as
a previewed change. A deleted legacy object is still served as a `Tombstone`
with `410 Gone`; its `Delete` uses the ActivityStreams context and the object's
standard addressing rows.


Create and edit a poll
----------------------

Declare both the `Create` and its embedded `Question` to save them together.
See the [poll validation contract] for supported choices and closing values.

~~~~ ts
const to = ["https://www.w3.org/ns/activitystreams#Public"];
const createPoll = {
  operation: "create",
  actorId,
  document: {
    "@context": [
      "https://www.w3.org/ns/activitystreams",
      { score: "https://example.com/score" },
    ],
    type: "Create",
    to,
    object: {
      type: "Question",
      content: "Choose a day",
      to,
      oneOf: [
        { type: "Note", name: "Monday", score: 1 },
        { type: "Note", name: "Friday" },
      ],
      closed: false,
    },
  },
  resources: [
    { path: [], kind: "activity" },
    { path: ["object"], kind: "object" },
  ],
} as const;
~~~~

Preview and commit `createPoll` as above. The saved `Create` stays out of the
outbox unless the request sets `publish: true`. For an object-only save, use
the `Question` as the root with an object descriptor at path `[]`.

Use the first saved resource as `poll` below. If editing it later, load its
current document and revision first. This edit reuses the saved choices as
`anyOf` and sets a closing timestamp.

~~~~ ts
const { oneOf: choices, ...savedFields } = poll.document;
if (!Array.isArray(choices)) throw new Error("Expected the saved choice list.");
const editPoll = {
  operation: "edit",
  actorId,
  objectId: poll.id,
  expectedRevisionId: poll.revisionId,
  document: {
    ...savedFields,
    anyOf: choices,
    closed: "2026-11-14T12:00:00Z",
  },
} as const;
~~~~

Preview and commit `editPoll` with the token and a transactional
`reserveDispatch` callback. The poll keeps its IRI. The generated `Update`
embeds the multiple-choice version, and the earlier `Create` retains its
single-choice version with `closed: false`.

[poll validation contract]: https://github.com/fedify-dev/drfed/blob/main/packages/models/README.md#document-validation


GraphQL
-------

`previewLocalCreate` and `commitLocalCreate` expose `create` without
`publish`, so they never add an outbox item nor need a dispatch reservation.
Both take the same `LocalCreateInput`; *packages/graphql/src/local-write.ts*
decodes its Relay IDs into the request the token binds, and refuses a
malformed ID or one of another type as `invalid_request` before the write
runs.  `createYogaServer()` makes its own `previewKey` with
`generatePreviewKey()` on the first preview or commit and never shares it,
since the server both signs a token and verifies it.

A preview shows each prepared document as saved, `bto` and `bcc` included,
and its `root` read by meaning, as `ResourceRevision.root` reads it once
saved.  Changes are `DocumentAddition`, `DocumentReplacement`, and
`DocumentRemoval`, each with only the `before` and `after` its operation
has, so a null there is a JSON `null`.  Failures are `LocalWriteFailure`
with a `LocalWriteErrorCode` that every local write mutation shares.

Edits and deletions will get their own preview and commit pairs, since their
inputs differ.


Compatibility
-------------

`createObject` keeps its established behavior through
`createLegacyObject()`: it creates a `Note` or `Article` with a `Create` in the
outbox, without delivering it, stores Fedify-serialized documents with blind
recipients, and captures legacy revisions. It shares the actor lock and
permission check with the common write, but takes no preview and runs no
document validation, because its input is not a submitted document. New
editors use the common write instead.

Tests live in *packages/federation/src/local-write.test.ts*, and PostgreSQL
concurrency tests in *local-write-postgres.test.ts* run with
`mise run test:postgres` and an isolated `DRFED_TEST_POSTGRES_URL`.
