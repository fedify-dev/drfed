---
added: 2026-12-19
updated: 2027-01-01
decision-makers:
  - name: Hyeonseo Kim
    email: gaebalgom@fedify.org
    website: https://gaebalgom.work/
    fediverse: "acct:gaebalgom@hackers.pub"
    github: dodok8
related:
  - ./0005-raw-json-editor-diagnostics.md
---

ADR 0006: Remote identity claims in local writes
================================================

Context and problem
-------------------

[#141] requires that unauthorized actor or resource identities be rejected by
the server even when a document is sent directly through the API, and that
the reason for a rejection be told apart by its code.  A developer must not be
able to save, and later send, an activity that speaks for someone else, such
as a `Create` of a `Note` attributed to an actor on another server.

Local writes, through `previewLocalCreate`, `commitLocalCreate`, and edits,
already check two kinds of identity claim.  A new resource's `id`, its author,
and `published` are server-owned, so a conflicting value is a
`server_owned_field_conflict`.  Any other `actor` or `attributedTo` value, `id`,
or `href` on a DrFed instance host must name an actor of the acting actor's
instance or a registered resource, or it is an `unauthorized_local_identity`.
Identities on other hosts are not checked, on the grounds that copying a
remote representation proves nothing about it.

That leaves a gap.  A preview of a `Create` that embeds a `Note` whose
`attributedTo` names an actor on another server was validated without a
diagnostic, and the same document could be committed.  The `Create` itself
belongs to the acting actor, but the embedded `Note` is not a new resource,
so nothing checks whom it is attributed to.  An `Announce` that embeds a
remote `Note` with a remote `id` passes for the same reason, and that is a
case the editor must keep supporting.

[#141]: https://github.com/fedify-dev/drfed/issues/141


Decision
--------

A local write may attribute content to an identity that is not on a DrFed
instance host only by embedding a resource DrFed already knows.  The rule
applies to every document of a write that is not a new resource, and to the
node objects of their extension values, which the instance host check covers
already.  It applies to previews and commits of creations and to edits alike.

 -  An `actor` or `attributedTo` value on another host, including the `id` of
    a document or the `href` of a `Link` embedded there, is allowed only when
    the document that makes the claim has an `id` that is a registered
    resource of a known kind.  Otherwise it is an `unauthorized_remote_identity`
    at its source path.  A new resource has no registered `id`, so its
    attribution property that the server does not own, such as `attributedTo`
    on an activity, cannot name another host.
 -  The `id` of an embedded document on another host must be a registered
    resource of a known kind.  Otherwise it is an `unknown_remote_resource` at
    its source path.  A node object that states nothing but its `id` and
    types is a reference, as an IRI is, and a `Link` is no resource, so
    neither is checked this way; a `Link` that names an actor is still
    checked as an actor claim.

Claims are compared as the context resolves them, as the instance host check
does, so aliases and compact IRIs cannot hide them.  Plain references, such as
an `object` or `inReplyTo` IRI, are not claims and are not checked.  An
extension node object that carries its own `@context` is not read by
`describeDocument()` and is marked `uninterpreted`, so its properties are not
inspected by either the instance host check or this check; federation reads
refuse to serve uninterpreted documents.

A rejected write keeps the `invalid_document` code.  The two new reasons are
diagnostic `reason` values in the `authority` category, beside
`server_owned_field_conflict` and `unauthorized_local_identity`, so a client
tells the causes apart by `reason`.  `DocumentAuthority`, which server code
passes to `prepareDocument()`, carries the reason for each denied path.


Rationale
---------

An embedded document with a registered `id` is a copy of something DrFed has
received, so embedding it does not create a new statement by its author.  An
embedded document without one, or with an `id` DrFed has never seen, is a new
statement, and attributing it to someone else is what [#141] asks to reject.

Requiring a registered `id` closes the gap without guessing intent from
activity types: checking only `Create` and `Update` would still let an
`Announce` carry a made-up `Note`.  Checking that an embedded document's `id`
shares its author's host would let a made-up `id` on that host pass, since an
`id` proves nothing until the resource is known.

Reasons in diagnostics, rather than new `LocalWriteErrorCode` values, keep
every finding of one write in one response with its path, as the existing
authority reasons are, and need no GraphQL schema change.

The rule has a cost.  DrFed registers a remote resource only when it receives
or backfills one; there is no mutation that fetches a remote object.  Until
DrFed has received a remote `Note`, an `Announce` can refer to it by IRI but
cannot embed it.

Revisit this decision if:

 -  DrFed gains a way to fetch and register a remote resource on request,
    which would lower the cost above.
 -  Embedding a registered document with an author other than the stored one
    turns out to be a way to speak for someone else, which would call for
    comparing the claim with the stored attribution.
 -  The acceptance criteria of [#141] come to require building documents that
    deliberately misattribute content, for example to test how a receiver
    handles them.
 -  `describeDocument()` gains support for reading scoped `@context` objects
    inside extension values, which would let both the instance host check and
    this check inspect claims inside them.


Alternatives considered
-----------------------

 -  *Keeping remote identities unchecked.*  It leaves the gap described above.
 -  *Requiring the author of an object in a `Create` or `Update` to be the
    acting actor.*  It allows the `Announce` case without registration, but an
    `Announce` could still embed a made-up `Note` attributed to anyone.
 -  *Requiring an embedded document's `id` to share its author's host.*  It
    needs no registration, but a made-up `id` on the author's host passes.
 -  *Also requiring an embedded registered document's author to match the
    stored one.*  It would reject altered copies too, but needs the stored
    attribution of every embedded document; it is left for later, as the
    second revisit condition says.
 -  *A new `LocalWriteErrorCode` for each cause.*  It would split findings that
    one write can have together and change the GraphQL schema.


Discussion history
------------------

 -  [#141] states the requirement for identities rejected by the server.
 -  [#214] found the gap with previews of the cases above and records this
    decision.

[#214]: https://github.com/fedify-dev/drfed/pull/214
