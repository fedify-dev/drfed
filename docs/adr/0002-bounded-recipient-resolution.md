---
added: 2026-12-17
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
  - ./0001-confirmed-delivery-plans.md
  - ./0004-delivery-records-before-the-queue.md
---

ADR 0002: Bounded recipient resolution
======================================

Context and problem
-------------------

Planning a delivery ([ADR 0001](./0001-confirmed-delivery-plans.md)) turns an
activity's addressing, or an override, into actors and inboxes.  Some targets
are stored in DrFed; others are remote actors and collections that have to be
fetched.  A remote collection can be paged, nested, cyclic, larger or smaller
than the `totalItems` it declares, or simply huge.  One plan must not exhaust
the process.  A chain of 12.6 MiB collections, each listing one actor 400,000
times and then the next collection, killed the process after 32 documents,
within the request budget of a single plan ([measurements][bounds-review]).

A plan is evidence of what a developer confirmed, so it has to be reproducible
from the records, and making it must not change the resources DrFed stores.

The inbox chosen for an actor decides whether the receiving server knows that
the actor is a recipient.  A server receiving at a shared inbox finds the
recipients from the addresses in the delivered body, and `bto` and `bcc` are
removed before sending.

[bounds-review]: https://github.com/fedify-dev/drfed/pull/212#pullrequestreview-6389003933


Decision
--------

### Targets

 -  Without an override, the targets are the IRIs that the plan's revision
    addresses.  With an override, they are the stored actors of `actorIds`,
    the collections of `collectionIds`, and the sender's followers collection
    when `includeFollowers` is set.  Either way, the Public collection and the
    sender are dropped.
 -  `actorIds` accept a stored actor the viewer may read.  `collectionIds`
    accept a collection within the resource lists of the sending actor's
    instance: one it owns or has received.
 -  DrFed sets no limit on the number of override targets.  An override that
    names more targets than the database driver binds in one query fails as
    `parameter_limit_exceeded` and stores nothing.

### Lookup

 -  A stored actor is read from its row, with no request.
 -  A collection a local actor owns is read from `collection_items`, the
    sender's followers included.
 -  Anything else is fetched with a document loader signed by the sender's
    key.  An actor becomes a recipient, a collection is traversed, and any
    other type is unresolved as `unsupported_type`.
 -  Nothing fetched is stored.  The plan keeps recipients and collections by
    IRI.

### Bounds

 -  One plan makes at most 64 collection requests, shared by pagination and
    nesting.  A fetched document counts once it turns out to be a
    collection.  There is no depth limit; a set of visited IRIs ends cycles.
 -  One plan looks at most at 1,000 actors, counting those left unresolved.
 -  One collection is read up to 1,000 items.
 -  A fetched document is read only up to 1 MiB of JSON text.
 -  What runs past a bound is unresolved as `limit_exceeded`, and the
    recipients found before it stay.
 -  Each actor and each unresolved IRI is resolved once per plan, and a
    collection reached from several targets is walked once.

### Results

 -  An unresolved target records one reason, with the response status or the
    error when there is one: `fetch_failed`, `access_denied`, `not_found`,
    `unsupported_type`, `no_inbox`, `limit_exceeded`, or `not_enumerable`.
    `not_enumerable` is a collection that does not list its members, or
    lists some without an `id`.
 -  A named collection traversed to its end is resolved, even when it is
    empty.  The plan records the recipients it reached, the items it listed,
    and the `totalItems` it declared.  A difference between the last two
    does not stop the plan from being sent.
 -  A `CollectionPage` named as a target gives its own items, and its `next`
    is not followed.

### Inboxes

 -  An actor needs an HTTP(S) inbox of its own.  One without is unresolved as
    `no_inbox`, whatever shared inbox it declares.  A shared inbox that is
    not an HTTP(S) URL is ignored.
 -  An actor is delivered through its shared inbox only when the delivered
    document shows that it is a recipient: the document names the actor in
    `to`, `cc`, or `audience`, or the actor is a member of the sender's
    followers collection and the document names that collection there.
    Otherwise the actor's own inbox is used.  An override never makes a
    recipient visible.
 -  An actor reached in several ways uses the shared inbox if any of the ways
    is visible.  An actor receives through one inbox per plan.
 -  Inbox URLs are grouped in their normalized form, so different spellings
    of one shared inbox become one destination.


Rationale
---------

The bounds limit total work rather than the shape of what is traversed, as
`MAX_PROBES` in *packages/federation/src/embedded.ts* does.  One request
counter covers pagination and nesting alike, so the traversal does not track
depth.  Counting the actors looked up rather than the recipients found bounds
the fetching work, failed lookups included ([first design][first-design]).

The item limit and the document size limit came from measurement.  Releasing
each parsed collection once its members were kept, or capping its items,
still let 64 chained documents kill the process.  With both, the chain took
197 seconds, mostly JSON-LD processing: about 0.7 seconds to expand and
1.2 seconds to compact each document.  The 1 MiB limit bounds all of that work
at once.  With the three bounds, 64 chained documents just under 1 MiB were
planned in 5.5 seconds with at most 84 MB of live heap.  A debugging tool has
no use for documents anywhere near Fedify's own 16 MiB limit
([measurements][bounds-review]).  Walking a shared collection once cut a
chain that every target walked again from 8.0 seconds and 436 MB of live
heap to 1.7 seconds and 52 MB.

Reading stored rows first lets a plan with registered IDs avoid remote
registration, as [#196] asks, and makes the plan reproducible.  Storing
nothing fetched keeps planning from registering up to 1,000 actors as a side
effect.  Fetches are signed with the sender's key, because ActivityPub
dereferences a collection with the sender's credentials
([federation design][federation-design]).

Reporting the driver's refusal keeps DrFed from holding a count limit in step
with each driver's parameter limit.  That needed drivers that refuse such a
query with an error that can be told apart and that leave the connection
usable: PGlite 0.5.10 or later and Drizzle ORM 1.0.0-rc.5 or later.

An empty collection traversed to its end is resolved so that the monitor can
tell an empty audience from a failed lookup.  Without a row for it, an empty
result could only be inferred from missing rows, which is also what a bug
looks like ([second review][revision-review]).  The plan keeps both the items
listed and the declared `totalItems`, because real servers often disagree
with themselves through cached counters or filtered members, and the
difference is evidence.

The shared inbox rule keeps a delivery from being recorded as `sent` while the
receiver drops it.  A recipient named only by `bto` or `bcc`, or reached only
through another collection or an override, leaves no trace in the delivered
body, so a shared inbox cannot tell it is a recipient; its own inbox names
it.  ActivityPub requires every actor to have an inbox and makes the shared
inbox an optional endpoint for wide delivery, so an actor without an inbox of
its own is not delivered to.  Delivery is an HTTP POST, so only HTTP(S)
inboxes are used; `http:` stays for local development servers.

The design has costs:

 -  Nothing bounds the total time of one plan.  Lookups run one at a time,
    each limited only by Fedify's 10-second timeout, so the worst case is
    about three hours.  A deadline, concurrent lookups, and asynchronous
    planning are left to [#145].
 -  Fedify still receives and parses up to 16 MiB of JSON before DrFed can
    refuse a document, since its body limit cannot be lowered.  Only the
    JSON-LD work is saved.
 -  A stored actor's inbox may be out of date.
 -  Nested collections have no row of their own.  A recipient records only
    the outermost named collection, and a count mismatch inside a nested
    collection is not shown.
 -  Blind recipients get their own inboxes, so one activity can take more
    deliveries.  Whether Mastodon drops a blind-only delivery at its shared
    inbox was not checked against its source.

Revisit this decision when:

 -  Fedify lets its document loaders take a body size limit.
 -  [#145] bounds the total time of a plan, or the budgets prove too small
    for real collections.
 -  [#143] registers remote actors per workspace, which could change what an
    override accepts.
 -  Receivers turn out to deliver to blind recipients from a shared inbox.

[first-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7575666319
[federation-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7587316654
[revision-review]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7584751891
[#143]: https://github.com/fedify-dev/drfed/issues/143
[#145]: https://github.com/fedify-dev/drfed/issues/145
[#196]: https://github.com/fedify-dev/drfed/issues/196


Alternatives considered
-----------------------

 -  *A depth limit for nested collections.*  Total budgets bound the work
    whatever the shape, as `MAX_PROBES` does, so a separate depth limit was
    not added ([first design][first-design]).
 -  *A limit on the number of override targets below the driver's.*  A
    review proposed one ([review summary][coderabbit-summary]).  It would
    have to follow each driver's parameter limit, while the driver's own
    refusal applies as it is.
 -  *Only cheaper item counting.*  Counting the items without compacting the
    document again would still leave the expansion of documents up to
    16 MiB ([measurements][bounds-review]).
 -  *The shared inbox whenever an actor declares one.*  The
    [federation design][federation-design] did so.  It could send blind
    recipients to a server that cannot tell they are recipients ([#212]).
 -  *The shared inbox when the actor's own inbox is unusable.*  An earlier
    implementation fell back to it.  It sent to actors the delivered body
    did not show, and ActivityPub requires the actor's own inbox.
 -  *Register fetched actors.*  Planning would change the stored resources
    as a side effect of a preview, for up to 1,000 actors.
 -  *Treat a mismatch between the items listed and `totalItems` as
    unresolved.*  Such mismatches are common on real servers and would block
    plans for no fault of the developer ([#212]).

[coderabbit-summary]: https://github.com/fedify-dev/drfed/pull/212#issuecomment-7621712392
[#212]: https://github.com/fedify-dev/drfed/pull/212
