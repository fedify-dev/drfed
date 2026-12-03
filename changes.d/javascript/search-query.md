---
links:
  '#139': https://github.com/fedify-dev/drfed/issues/139
  '#191': https://github.com/fedify-dev/drfed/pull/191
---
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
