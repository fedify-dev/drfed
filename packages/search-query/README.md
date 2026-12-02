DrFed search query
==================

`@drfed/search-query` parses DrFed search text into an immutable
`CheckedExpression` ready for compilation. Property paths and IRI literals
keep their original spelling after validation with Fedify's `parseIri()`.
`TIME` literals require `Temporal.Instant` in the runtime. The package is
independent of GraphQL and database code.

~~~~ typescript
import { queryParser } from "@drfed/search-query";

const parsed = queryParser.run(
  '.<https://www.w3.org/ns/activitystreams#content> ~= "hello world"',
);
if (parsed.isError) throw new Error(parsed.error);
const expression = parsed.result;
~~~~

Paths use adjacent `.<IRI>` segments with absolute property IRIs. Nested
paths walk embedded values in the document without following IRI references.

| Syntax               | Right-hand side                                                                    |
| -------------------- | ---------------------------------------------------------------------------------- |
| `=`                  | A quoted string, an IRI such as `<https://example.org/alice>`, or a `TIME` literal |
| `~=`                 | A quoted substring                                                                 |
| `<`, `<=`, `>`, `>=` | A `TIME` literal such as `TIME "2026-12-01T00:00:00Z"`                             |

When DrFed executes a `~=` query, it matches the substring literally and
ignores case. `%`, `_`, and `!` are ordinary characters and do not need
escaping.

Use `NOT`, `AND`, and `OR` (in that order of precedence), and parentheses
to group expressions. The parser does not execute the query or select
which revisions to search.


Query examples
--------------

Each line in a block is a separate query.

Match a string, a substring, or an IRI:

~~~~ text
.<https://www.w3.org/ns/activitystreams#name> = "Release notes"
.<https://www.w3.org/ns/activitystreams#content> ~= "hello world"
.<https://www.w3.org/ns/activitystreams#attributedTo> = <https://example.org/alice>
~~~~

Compare a `published` timestamp. `TIME` literals require a UTC offset
such as `Z` or `+09:00`. These comparisons check a timestamp in the
document; they don't change the cutoff that selects a revision.

~~~~ text
.<https://www.w3.org/ns/activitystreams#published> = TIME "2026-12-01T00:00:00Z"
.<https://www.w3.org/ns/activitystreams#published> < TIME "2026-12-01T00:00:00Z"
.<https://www.w3.org/ns/activitystreams#published> <= TIME "2026-12-01T00:00:00Z"
.<https://www.w3.org/ns/activitystreams#published> > TIME "2026-12-01T00:00:00Z"
.<https://www.w3.org/ns/activitystreams#published> >= TIME "2026-12-01T00:00:00Z"
~~~~

Combine conditions, or match the `name` of an embedded `attachment`:

~~~~ text
(.<https://www.w3.org/ns/activitystreams#name> = "Release notes" OR .<https://www.w3.org/ns/activitystreams#content> ~= "changelog") AND NOT .<https://www.w3.org/ns/activitystreams#content> ~= "draft"
.<https://www.w3.org/ns/activitystreams#attachment>.<https://www.w3.org/ns/activitystreams#name> = "Cover image"
~~~~
