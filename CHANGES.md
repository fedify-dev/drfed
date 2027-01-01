DrFed changelog
===============

Version 0.2.0
-------------

To be released.

### DrFed

 -  Activities and objects saved by the common write operations are now
    served over ActivityPub as they were saved, with their extension
    properties and without blind recipients, also inside extension values.
    Published activities of every type appear in the actor's outbox beside
    existing `Create` activities. Earlier activities keep the versions they
    embedded after an edit.  A deleted object is answered with a `Tombstone`,
    and its `Delete` is the only activity about it that remains retrievable.  A
    Public activity that embeds content addressed to particular recipients,
    even inside an extension value, is not served. Existing IRIs do not change.
    [[#153], [#177] by ChanHaeng Lee\]
 -  Added a raw JSON editor for building activities and objects, linked
    from each instance page.  It highlights JSON syntax, shows a JSON
    syntax error at its location, validates the document on the server for
    the selected actor and kind without saving it, and lists the server's
    diagnostics with their field paths.  Once a document is validated, Save
    creates exactly what was validated and links to the saved resource.
    Its Format button, also bound to Shift+Alt+F, reindents the text
    without changing anything but whitespace, so duplicate keys and number
    spellings stay as written.  A byte order mark at the start of pasted
    text is removed.  [[#141]]
 -  Added a resource browser to local instance pages. Browse activities,
    objects, and collections without opening an actor first. An activity's
    page links to the deliveries the instance sent it in, and a collection
    without saved revisions shows its owner and members. Search objects in
    the selected instance and open the exact revision that matched. The page
    address keeps the search and its cutoff when you return from a revision.
    [[#139], [#191]]
 -  Added immutable document histories for local object creation and accepted
    incoming Create activities. Database upgrades retain existing object and
    activity documents, including those of deleted objects. Back up and stop
    DrFed before running `drfed-migrate`.  [[#150], [#164] by Hong Minhee\]
 -  Added saved choices and closing values to the resource revision view
    for standalone and embedded `Question` objects. [[#155], [#185]]
 -  Changed <https://drfed.org/> to serve the DrFed documentation for the
    highest released version, prereleases included, along with a changelog
    page. Documentation for the development version is available at
    <https://canary.drfed.org/>.  [[#134], [#137] by ChanHaeng Lee\]
 -  Fixed actor, instance, and actor and object creation pages that kept
    showing the previous actor or instance when moving within the web UI to
    another page of the same kind.  The object creation form no longer
    submits with an actor of the previously shown instance, and the page
    title now follows the page shown.  An actor or object creation that
    finishes after leaving its page no longer changes the page shown and is
    reported in a notification naming its instance.
    [[#183], [#184] by Hyeonseo Kim\]
 -  Published the official container image `ghcr.io/fedify-dev/drfed` for
    `linux/amd64` and `linux/arm64`, with all four commands, along with
    installation guides for Docker, Podman, and other container tools and
    Compose examples for PGlite and PostgreSQL. Inside the image,
    `drfed-server` and `drfed-web` listen on `0.0.0.0` by default; any
    configured listen address still takes precedence.
    [[#135], [#167] by ChanHaeng Lee\]
 -  The server now delivers through a message queue that retries failed
    deliveries, kept in PostgreSQL when it is used, and tries at each start to
    hand over again the sends a stopped server left unfinished; one that fails
    again is logged and left for the next start.
    [[#196], [#212] by ChanHaeng Lee\]

[#134]: https://github.com/fedify-dev/drfed/issues/134
[#135]: https://github.com/fedify-dev/drfed/issues/135
[#137]: https://github.com/fedify-dev/drfed/pull/137
[#139]: https://github.com/fedify-dev/drfed/issues/139
[#141]: https://github.com/fedify-dev/drfed/issues/141
[#150]: https://github.com/fedify-dev/drfed/issues/150
[#153]: https://github.com/fedify-dev/drfed/issues/153
[#155]: https://github.com/fedify-dev/drfed/issues/155
[#164]: https://github.com/fedify-dev/drfed/pull/164
[#167]: https://github.com/fedify-dev/drfed/pull/167
[#177]: https://github.com/fedify-dev/drfed/pull/177
[#183]: https://github.com/fedify-dev/drfed/issues/183
[#184]: https://github.com/fedify-dev/drfed/pull/184
[#185]: https://github.com/fedify-dev/drfed/pull/185
[#191]: https://github.com/fedify-dev/drfed/pull/191
[#196]: https://github.com/fedify-dev/drfed/issues/196
[#212]: https://github.com/fedify-dev/drfed/pull/212

### CLIs

 -  Added `drfed-migrate --expand-revisions`, which applies pending
    migrations, then records the JSON-LD expansion of every revision stored
    without one, loading the remote contexts its document names.  Run it once
    after upgrading; running it again records nothing new.  It cannot be
    combined with `--check`.  Add `--retry-failed` to expand again the
    revisions whose expansion failed, such as when a remote context could not
    be loaded.  [[#187] by Hyeonseo Kim\]

[#187]: https://github.com/fedify-dev/drfed/issues/187

### GraphQL APIs

 -  Added `DocumentNode.poll` to read the choices and closing value of a saved
    `Question`, including polls embedded in historical activities.
    [[#155], [#185]]
 -  Added `Resource.currentRevision`, `Resource.revisions`, newest first,
    `Resource.revision(sequence:)`, and the `ResourceRevision` node, which
    return the saved revisions of a resource, including those of resources
    saved without legacy details.
    Each revision returns its saved JSON, whiteout deletion details, and what
    the current validator finds in it.  When the validator reads the
    document, `root` describes it by meaning, whatever keys spell its
    properties: the relations and recipients of the root and of every
    document it embeds, with the resource currently registered under each
    IRI, and its custom extension properties.  Each revision is read by
    evidence of its own: local revisions by anyone, revisions addressed to the
    public by anyone, and received revisions by members of the instance that
    received them.  Administrators read every revision, and the current
    revision of a resource with legacy details is also readable to whoever
    may read those details.  `DocumentNode.source` tells which revision an
    embedded document came from, whether it keeps that revision's contents or
    was derived from it, and whether that revision is still current,
    superseded, or deleted; it is null when the viewer may not read that
    revision, and the embedded document itself stays readable.  Deleting a
    resource or its author hides none of its revisions by itself.  A `Resource`
    is returned by `node`, `Activity.object`, and relations and recipients
    whenever the viewer may read one of its revisions, even after its current
    state was restricted, while `Resource.detail` and the typed node stay
    hidden. `Actor.objects` takes a `filter` whose `includeDeleted` lists
    deleted objects too, and `Object.deleted` tells when one was deleted.
    [[#154], [#182] by Chanhaeng Lee, Hyeonseo Kim\]
 -  Added instance-scoped resource lists and lookups, ownership and inbound
    delivery evidence, the deliveries an instance sent an activity in, and
    `LocalInstance.searchObjects`. Search takes a cutoff and returns the
    exact revisions that matched. [[#139], [#191]]
 -  Added `planActivityDelivery`, `sendActivity`, and
    `cancelActivityDeliveryPlan` to send a saved activity in two steps. A plan
    shows the destinations, their recipients, the collections traversed, and
    what could not be resolved before anything is sent, and may override the
    addressing without changing the document. Each traversed collection
    shows its `itemCount`, the items it listed, beside its
    `declaredTotalItems`, the `totalItems` it declared, so that a difference
    between them is visible. Sending takes an
    `idempotencyKey`, happens once per activity, and returns an
    `ActivityDispatch` with the number of destinations by delivery status;
    a `queued` delivery whose hand-over to the queue is not recorded counts as
    `reserved`, even if the queue has it, and `ActivityDelivery.enqueued`
    tells when it was handed over.
    An activity or a plan the viewer may not read fails as one that does not
    exist, except that a plan's author who may no longer send as its actor
    gets that failure, such as `not_instance_member`. Extension properties are
    sent with the meaning they were saved with, on the activity and on what it
    embeds, spelled with full IRIs under Fedify's `@context`; a term no context
    defines and a type Fedify does not know are not sent. When the document
    cannot be expanded offline, no extension property is sent, and a property
    Fedify refuses is sent only as Fedify parsed it, so one Fedify does not
    know is left out; both are logged as warnings. `ActivityDelivery.payload`
    holds the document as it was serialized before signing.
    [[#196], [#212] by ChanHaeng Lee\]
 -  Added `previewLocalCreate` and `commitLocalCreate` to save new local
    resources without sending them: an object alone, an activity, or an
    activity with new nested objects or activities, each declared with its
    path and kind rather than inferred from `type`. A preview writes nothing
    and returns the documents a commit with its token saves, `bto` and `bcc`
    included, read by meaning as `DocumentNode`s, along with every change the
    server makes and validator warnings. A commit with the same input saves
    them all or nothing and returns their `Resource` and `ResourceRevision`;
    it never adds an outbox item nor schedules delivery. A token expires after
    an hour or when the server restarts. Both return a `LocalWriteFailure`
    whose `code` tells apart malformed input, invalid documents, unavailable
    sources, stale previews, and why the viewer may not write as the actor.
    [[#194], [#206] by ChanHaeng Lee\]
 -  Fixed `Resource.detail` to return `null` without a field error when the
    resource has no corresponding detail record.
    [[#150], [#164] by Hong Minhee\]
 -  `previewLocalCreate`, `commitLocalCreate`, and local edits now refuse a
    document that speaks for an identity on another server.  An `actor` or
    `attributedTo` value off DrFed instance hosts is allowed only in an
    embedded document whose `id` names a registered resource of a known kind,
    and an embedded copy of a remote document must have such an `id`; a node
    object with only an `id` and a type, or a `Link`, is not a copy.  The
    refusals are an `invalid_document` failure with the new
    `unauthorized_remote_identity` and `unknown_remote_resource` diagnostic
    reasons in the `authority` category.  [[#141]]

[#154]: https://github.com/fedify-dev/drfed/issues/154
[#182]: https://github.com/fedify-dev/drfed/pull/182
[#194]: https://github.com/fedify-dev/drfed/issues/194
[#206]: https://github.com/fedify-dev/drfed/pull/206

### JavaScript/TypeScript APIs

 -  Added `@drfed/federation/delivery-plan` to plan, confirm, deliver, and
    recover the delivery of a saved activity, and `@drfed/models/delivery-plan`
    to store plans and dispatches. `planDelivery()` takes a `signal` that
    cancels planning before anything is stored, and the collections a plan
    traversed carry `itemCount`, the items listed, and `declaredTotalItems`,
    the `totalItems` declared. `withExtensionProperties()` makes a parsed
    activity carry the extension properties of its document when Fedify
    serializes it. [[#196], [#212] by ChanHaeng Lee\]
 -  Added `@drfed/federation/local-write`, the common write operations for
    local resources. `previewLocalWrite()` shows every value the server adds,
    including new IRIs, timestamps, and generated activities, and returns a
    token; `commitLocalWrite()` saves exactly those values after checking
    permission again, all or nothing. It saves an object alone, an activity
    that refers to existing resources or IRIs, or an activity with new nested
    objects or activities, and commits actual edits and deletions of current
    objects with a generated `Update` or `Delete`. Saving never delivers
    anything; publishing, editing, and deleting add an activity to the outbox
    and require a dispatch reservation from the caller.
    [[#152], [#173] by Hong Minhee\]
 -  Added `createLegacyObject()` to `@drfed/federation/local-write`, the
    operation behind the `createObject` mutation, which creates a Note or
    Article with a `Create` in the outbox as before, and
    `isLocalWriteError()`, which tells the error it returns from the object
    it creates.
    [[#152], [#173] by Hong Minhee\]
 -  Added `describeDocument()` to `@drfed/models/document`, which describes a
    valid document's embedded documents, the standard properties their keys
    stand for, and their IRI references with compact IRIs expanded, as the
    validator reads them.
    [[#152], [#173] by Hong Minhee\]
 -  Added `writeTypedResourceRevision()` to `@drfed/models/resource-revision`
    to edit or delete an object that has a legacy typed row while keeping the
    row and its history in step. Revision appends and the new
    `storeAddressingOccurrences()` and `replaceAddressing()` in
    `@drfed/models/resource` also accept addressing occurrences with their
    source positions.
    [[#152], [#173] by Hong Minhee\]
 -  A refusal of `previewLocalWrite()` and `commitLocalWrite()` to write as
    an actor names its cause: `actor_not_found`, `actor_not_local`,
    `actor_deleted`, `not_instance_member`, `membership_pending`, or
    `instance_expired`.
    [[#194], [#206] by ChanHaeng Lee\]
 -  Added `generatePreviewKey()` to `@drfed/federation/local-write` to make
    the preview key of `LocalWriteEnvironment`.
    [[#194], [#206] by ChanHaeng Lee\]
 -  Added `@drfed/models/expansion`, whose `expandDocument()` expands a
    document with the JSON-LD processor Fedify uses, reading only preloaded
    and given contexts, and reports the terms it dropped or kept as blank node
    identifiers.  Appending a revision through
    `@drfed/models/resource-revision` now records its expansion, which
    `loadRevisionExpansion()` reads; snapshots accept a precomputed
    `expansion`, and an embedded snapshot requires one.
    [[#187] by Hyeonseo Kim\]
 -  Added `gatherContexts()` and `expandGathered()` to
    `@drfed/federation/expansion`, which gather a document's remote contexts
    before a transaction and expand it from them inside one, and
    `backfillExpansions()` to `@drfed/federation/expansion-backfill`, whose
    `retryFailed` option expands failed revisions again.
    [[#187] by Hyeonseo Kim\]
 -  Added `@drfed/models/resource-revision` to append and read immutable
    ActivityStreams document histories. An append fails when its expected
    revision ID is stale, and object histories can end with a whiteout deletion
    marker.
    [[#150], [#164] by Hong Minhee\]
 -  Added `lockPersistentPglite()` to `@drfed/models/pglite-store`, which
    takes the lock that owns a persistent PGlite data directory without
    opening the database, so that a tool can change the directory's files
    while no server or migration uses it.  Like `openPersistentPglite()`, it
    fails with the `locked` code while another owner holds the directory.
    [[#200], [#202] by Hyeonseo Kim\]
 -  Added poll validation to `validateDocument()` in `@drfed/models/document`:
    `Question` documents support single- or multiple-answer choices and
    boolean/date-time closing conditions. Supplying both choice modes reports
    `mutually_exclusive_properties` at the original fields. Supported choice
    content and custom extensions are retained during validation.
    [[#155], [#185]]
 -  Added the `@drfed/federation/document` subpath.  Its
    `interpretDocument()` returns every vocabulary document of a saved
    document with its relations, recipients, and custom extension
    properties, read by meaning as the validator reads them.
    [[#154], [#182] by Chanhaeng Lee, Hyeonseo Kim\]
 -  Added `extensionProperties` to the nodes `describeDocument()` in
    `@drfed/models/document` returns: the source keys of each document's
    custom extension properties.
    [[#154], [#182] by Chanhaeng Lee, Hyeonseo Kim\]
 -  Added the `@drfed/federation/serving` subpath.  It exports
    `publicDocument()`, the serialization federation reads use for saved
    documents, `parseVocab()`, which parses such a document into a Fedify
    vocabulary object, and `loadActivitySnapshot()`.
    [[#153], [#177] by ChanHaeng Lee\]
 -  Added `extensions` to the nodes `describeDocument()` in
    `@drfed/models/document` returns: the JSON-LD node objects in their
    extension values, with the standard properties their keys stand for,
    their types and their IRI references.
    [[#153], [#177] by ChanHaeng Lee\]
 -  Added the `@drfed/search-query` package, which parses object search
    query text into a checked expression tree.  `queryParser` reports an
    error for invalid query text, and `checkExpression()` checks a tree built
    in code against the same rules.  [[#139], [#191]]
 -  Added `compileExpression()` in `@drfed/models/search-query-compiler`,
    which turns a checked search expression into a SQL predicate over one
    expanded JSON-LD document.  The caller still selects revisions and
    enforces authorization.  [[#139], [#191]]
 -  Added `toGraphQLInput()` in `@drfed/graphql/search-expression-wire`,
    which encodes a checked search expression as the value of a GraphQL
    `SearchExpressionInput` variable.  [[#139], [#191]]
 -  Added the `@drfed/vocab` package, whose `knownProperties` catalog
    gives a label, a description, and a link to the definition of
    every property of the Activity Streams namespace and of the extension
    properties major fediverse implementations send, keyed by absolute property
    IRI.  Descriptions are CommonMark, followed by the definitions of the
    links they use.  Entries also give the declared range and whether multiple
    values are allowed when the vocabulary defines them, and looking up an
    unlisted IRI returns `undefined`.  Localized text is keyed by language tag
    in the form `parseLanguageTag()` gives, the base name of a minimized locale
    such as `zh-TW` for `zh-Hant-TW`, and describes each of the 675 tags in
    `KNOWN_LANGUAGE_TAGS`, such as `ko`, as a property.
    [[#186], [#189] by ChanHaeng Lee\]
 -  Added `validateDocument()` in `@drfed/models/document` for parsed
    ActivityStreams documents. It returns structured errors and compatibility
    warnings with original nested field and list-entry paths, preserves custom
    properties as opaque JSON with warnings, and offers inspectable omission
    previews for empty arrays on supported properties and absent identifiers.
    [[#151], [#166] by Jiwon Kwon\]
 -  Added `prepareDocument()` to compare documents with trusted server-supplied
    authority outcomes and creation values. It reports denied identities and
    server-owned-field conflicts and returns explicit generated-field changes
    with an independent preview. Permission decisions, identity allocation,
    and persistence remain the caller's responsibility.
    [[#151], [#166] by Jiwon Kwon\]
 -  Added offline validation coverage for all named activity types and selected
    Object, actor, collection, and Link types. Validation and preparation
    preserve input and perform no remote lookups, resource writes, or delivery.
    Embedded document and extension traversal is limited to 64 path segments;
    deeper values produce a support error and an incomplete result.
    Unsupported types, properties, and context forms produce support findings;
    poll-specific rules remain separate work. The supported properties and
    representation limits are documented in *packages/models/README.md*.
    [[#151], [#166] by Jiwon Kwon\]
 -  `appendResourceRevision()` and `writeTypedResourceRevision()` in
    `@drfed/models/resource-revision` accept `embeddings`, which record the
    revision each embedded document came from and whether it keeps that
    revision's contents or was derived from it.  `commitLocalWrite()` in
    `@drfed/federation/local-write` records them for every document it saves,
    and `create` and `edit` requests accept `sources` to declare the revision
    an embedded document was loaded from.  Declaring sources requires the
    `unreadableRevisions` option of `previewLocalWrite()` and
    `commitLocalWrite()`, such as `unreadableSources()` of the new
    `@drfed/graphql/readable`; a source that is missing or that the member
    may not read fails alike with `source_unavailable`.
    [[#154], [#182] by Chanhaeng Lee, Hyeonseo Kim\]
 -  `commitLocalWrite()` in `@drfed/federation/local-write` checks declared
    sources inside its transaction, after locking the acting actor, and
    passes the transaction to the `unreadableRevisions` option; it also locks
    the member's membership and the instance's local row `FOR SHARE` and
    decides by the rows it locked.  `unreadableSources()` in
    `@drfed/graphql/readable` makes that check by the account as stored and
    locks the rows it decides by.  A membership revocation, an expiry or
    `admin` change, a new revision of a source's resource, or a new decision
    of what a delivery that opens a source carried that starts during a
    commit now waits until the commit ends, instead of landing
    between the check and the save.  A commit that PostgreSQL aborts to break
    a deadlock fails with `concurrent_write`, a new `LocalWriteErrorType`,
    instead of throwing.
    [[#204], [#206] by ChanHaeng Lee\]

[#151]: https://github.com/fedify-dev/drfed/issues/151
[#152]: https://github.com/fedify-dev/drfed/issues/152
[#166]: https://github.com/fedify-dev/drfed/pull/166
[#173]: https://github.com/fedify-dev/drfed/pull/173
[#186]: https://github.com/fedify-dev/drfed/issues/186
[#189]: https://github.com/fedify-dev/drfed/pull/189
[#200]: https://github.com/fedify-dev/drfed/issues/200
[#202]: https://github.com/fedify-dev/drfed/pull/202
[#204]: https://github.com/fedify-dev/drfed/issues/204


Version 0.1.0
-------------

Released on October 13, 2026. Initial release.
