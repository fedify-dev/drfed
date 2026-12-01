DrFed search query
==================

`@drfed/search-query` parses DrFed search text into an immutable
`CheckedExpression` ready for compilation. Property paths and IRI literals
keep their original spelling after validation with Fedify's `parseIri()`.
`TIME` literals require `Temporal.Instant` in the runtime. The package is
independent of GraphQL and database code.
