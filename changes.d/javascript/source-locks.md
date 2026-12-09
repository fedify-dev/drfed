---
links:
  '#204': https://github.com/fedify-dev/drfed/issues/204
  '#206': https://github.com/fedify-dev/drfed/pull/206
---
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
    [[#204], [#206] by ChanHaeng Lee]
