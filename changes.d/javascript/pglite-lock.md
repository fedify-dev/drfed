---
links:
  '#200': https://github.com/fedify-dev/drfed/issues/200
  '#202': https://github.com/fedify-dev/drfed/pull/202
---
 -  Added `lockPersistentPglite()` to `@drfed/models/pglite-store`, which
    takes the lock that owns a persistent PGlite data directory without
    opening the database, so that a tool can change the directory's files
    while no server or migration uses it.  Like `openPersistentPglite()`, it
    fails with the `locked` code while another owner holds the directory.
    [[#200], [#202] by Hyeonseo Kim]
