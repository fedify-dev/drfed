---
name: drfed-seed-data
description: >-
  Add or update DrFed development seed cases after changing what DrFed stores
  or shows from storage: the Drizzle schema or migrations in @drfed/models,
  write paths in @drfed/federation (local writes, inbox persistence, activity
  deliveries), or GraphQL fields and web pages that present stored states.
  Use it so that every new state can be seen in a store made by mise run
  seed, and whenever editing scripts/seed/.
---

DrFed development seed
======================

`mise run seed` fills a development PGlite store with accounts, two
workspaces, and a list of cases, each of which creates one state to look at
in the UI.  `mise run seed:reset` empties the store so that it can be seeded
again.  `mise run dev` never seeds, and always opens *.pgdata*.

Both commands are for development only.  Never run them against the
database of a deployment or a store that holds data to keep.


When to add a case
------------------

Add a case when a change makes a state the seed cannot show yet:

 -  a new resource kind, property, or revision field;
 -  a new way to write data, such as a new local write, inbox listener, or
    delivery outcome;
 -  a state that viewers read differently, such as a deletion, a failure, or
    a private revision;
 -  a GraphQL field or web page that presents one of those.

Do not add a case for an internal refactor, a test-only change, or a state an
existing case already shows.


How the seed is built
---------------------

 -  *scripts/seed/environment.mts* opens and migrates the store, refuses a
    store that was seeded before, and creates the shared environment: Alice
    in workspace A, whose actor writes every local resource, Bob in
    workspace B, which only receives, and an admin in no workspace.
 -  *scripts/seed/case.mts* defines a case: `{ key, title, run }`, where
    `run(context)` returns the resources to open in the UI.
 -  *scripts/seed/cases/\*.mts* hold the cases, grouped by what they show;
    *cases/index.mts* lists every group in the order the seed runs them.
 -  *scripts/seed/writers/* hold every way the seed writes data.
 -  *scripts/seed/report/* reads every seeded resource as Alice, Bob, the
    admin, and an anonymous viewer through GraphQL, prints it, and fails the
    seed when any read returns GraphQL errors.


Adding a case
-------------

1.  State in one sentence the state the case creates; that sentence is its
    title.
2.  Find the path through which DrFed itself creates that state, and pick
    the writer for it from the table below.
3.  Write a `CaseRun` in the file of its group, or a new file under
    *cases/* that *cases/index.mts* lists, and add `{ key, title, run }` to
    the group's list.  The key is a stable kebab-case name, such as
    `deleted-after-failure`; the report shows it after the title.
4.  Return each resource to look at with `labelled()`, named as the UI shows
    it, such as `Create of the Note`.
5.  Stop `mise run dev`, run `mise run seed:reset` and then `mise run seed`
    to seed *.pgdata*, and read the case in the report for all four viewers.
    When the change is visible in the UI, start `mise run dev` and open the
    resources there; it reads only *.pgdata*, so a store seeded with
    `--data-path` is for the report alone.
6.  Run `node --test scripts/seed/*.test.mts` after building, or
    `mise run test`.


Rules
-----

 -  A case reads only its `context`.  Never look up another case's result or
    its data; the order of the list is not a dependency.
 -  One case, one state.  Do not change what an existing case means; add a
    new case instead.
 -  Write through the first path in this table that can create the state,
    and say in a comment why a lower one was needed:

    | Data                                    | Path                                                | Where                    |
    | --------------------------------------- | --------------------------------------------------- | ------------------------ |
    | Instances and actors                    | GraphQL mutations                                   | *environment.mts*        |
    | Local resources: save, edit, delete     | `createWriter()`, the common local write            | *writers/local.mts*      |
    | Objects on actor pages                  | `createLegacy()`, as the `createObject` mutation    | *writers/legacy.mts*     |
    | Documents the local write refuses       | `appendResourceRevision()` in the case              | *cases/\*.mts*           |
    | Accounts and sessions                   | Direct inserts                                      | *environment.mts*        |
    | Received documents                      | `receiveNote()`, direct inserts                     | *writers/received.mts*   |
    | Deliveries between or beyond workspaces | `recordDelivery()`, `recordRemoteDelivery()`        | *writers/deliveries.mts* |

 -  Every revision must have its expansion.  `appendResourceRevision()`
    expands a document offline unless it is embedded; pass the expansion of
    an embedded snapshot yourself.
 -  Never depend on generated IDs, usernames, or timestamps; they differ on
    every run.


Pitfalls
--------

 -  Only one process can open a store.  Stop `mise run dev` before seeding or
    resetting.
 -  A store is seeded once, because revisions are immutable.  Run
    `mise run seed:reset` to seed it again; it keeps the *.drfed.lock* file.
 -  A viewer who may not read a revision reads an empty history or no
    current revision, not an error.  Check the restricted viewers too.
