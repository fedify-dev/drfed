---
links:
  '#194': https://github.com/fedify-dev/drfed/issues/194
  '#206': https://github.com/fedify-dev/drfed/pull/206
---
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
    [[#194], [#206] by ChanHaeng Lee]
