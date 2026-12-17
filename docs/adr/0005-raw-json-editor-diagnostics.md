---
added: 2026-12-17
decision-makers:
  - name: Hyeonseo Kim
    email: gaebalgom@fedify.org
    website: https://gaebalgom.work/
    fediverse: "acct:gaebalgom@hackers.pub"
    github: dodok8
---

ADR 0005: Parsing and diagnostics of the raw JSON editor
========================================================

Context and problem
-------------------

[#141] asks for a raw JSON mode for building activities and objects.
Developers paste and edit complete JSON-LD documents, including fields that a
structured form does not expose.  The editor must keep draft text even while it
is not parseable JSON, report JSON syntax locations, semantic field paths,
permission failures, and compatibility warnings separately, and never submit a
partial document.  It must not report an unusual but valid document, such as a
standalone `Question`, as a syntax error.

The issue also forbids a parallel validation path: the raw mode must share
validation with the structured builder.  [#206] added that shared path to
GraphQL.  `previewLocalCreate` takes an actor, a parsed JSON object, and a
declaration of the documents to save as new resources.  It writes nothing, and
returns the documents a commit would save, the changes the server makes, and
validator warnings, or a `LocalWriteFailure` whose diagnostics carry a
`FieldPath` of source keys, such as `["object", "tag", 0]`.
`commitLocalCreate` saves exactly what a preview showed.

Two parts are missing for the editor.  `JSON.parse` reports only a message for
the first error and silently keeps the last of duplicate keys, so the editor
needs a parser with source ranges.  A `FieldPath` names a place in the value,
not in the text, so the editor needs to map paths back to ranges in the text
the user typed.

[#141]: https://github.com/fedify-dev/drfed/issues/141
[#206]: https://github.com/fedify-dev/drfed/pull/206


Decision
--------

The raw editor uses [CodeMirror 6] for editing and [Momoa] in `json` mode as
the authority on JSON syntax.  Semantic validation comes only from the server,
through `previewLocalCreate`.  This record covers parsing and diagnostics; the
raw-to-form handoff ([#140]), sending ([#145]), and durable drafts ([#144]) are
out of its scope.

[CodeMirror 6]: https://codemirror.net/
[Momoa]: https://github.com/humanwhocodes/momoa
[#140]: https://github.com/fedify-dev/drfed/issues/140
[#144]: https://github.com/fedify-dev/drfed/issues/144
[#145]: https://github.com/fedify-dev/drfed/issues/145

### Editor

The editor uses `@codemirror/view`, `@codemirror/state`,
`@codemirror/commands`, `@codemirror/lang-json`, and `@codemirror/lint`,
without the `codemirror` meta package's `basicSetup`.  Only the route that
hosts the editor loads it, lazily.  `EditorView` needs a DOM, so the editor
mounts on the client only.

### Pipeline

1.  *Paste.*  When pasted text starts with a byte order mark (U+FEFF), the
    editor removes that one character and tells the user in a toast.  The
    removal is part of the paste's edit, so a single undo returns to the text
    before the paste.  A U+FEFF inside a string is content and stays.  A
    leading byte order mark that arrives other than by pasting remains a syntax
    error, as it is for `JSON.parse`.
2.  *Parse.*  Momoa parses the text.  On a syntax error the editor keeps the
    text, shows the error at its location, and makes no value; validating and
    saving are disabled.
3.  *Checks on the syntax tree.*  On valid JSON, the editor walks Momoa's
    syntax tree:
     -  A duplicate key is a warning on every earlier occurrence, saying that
        the last one is used, as `JSON.parse` does.
     -  A number whose source text differs from the number it evaluates to,
        such as `12345678901234567890`, is a warning.
     -  A root that is not an object is an error, since `LocalCreateInput`
        takes a JSON object.  It is not a syntax error.
4.  *Value.*  Momoa's `evaluate()` makes the value submitted to the server.  It
    must equal `JSON.parse()` of the same text, with a `__proto__` key kept as
    an own property.
5.  *Path index.*  The editor maps each `FieldPath` to the ranges of the
    member's key, its value, and the whole member.  With duplicate keys, the
    last member is indexed, matching the value.
6.  *Server validation.*  The editor calls `previewLocalCreate` only when the
    user presses a Validate button.

### Diagnostics

Every diagnostic has one shape:

~~~~ ts
interface RawDiagnostic {
  readonly source: "syntax" | "json" | "server" | "permission";
  readonly severity: "error" | "warning";
  readonly range: readonly [number, number];
  readonly path?: FieldPath;
  readonly category?: string;
  readonly reason?: string;
  readonly message: string;
}
~~~~

`source` tells apart the kinds of finding [#141] asks to report separately.
Server diagnostics keep the `severity`, `category`, and `reason` the server
gives.  A `LocalWriteFailure` whose `code` concerns the actor or membership is
a `permission` diagnostic on the whole document.

The path index places a server path:

 -  An existing member at its key.
 -  An array element at its value.
 -  A missing member, such as a required field, at the opening brace of the
    nearest existing ancestor object, with the missing key named in the message.

### States

The editor shows one of four states:

 -  *Invalid JSON*: there is a syntax error.
 -  *Not validated*: the JSON parses; only local diagnostics are shown.
 -  *Validated*: the last preview of this exact text returned no errors.
    Warnings are counted.
 -  *Rejected*: the last preview of this exact text returned errors.

Any edit discards server diagnostics and returns to *Not validated*.  Local
checks alone never show *Validated*.

### Resource declaration

The editor declares only the root document, `[]`, as a new resource.  It
suggests its `kind`, `object` or `activity`, from `type`, and the user may
change it.  A nested document, such as the `Note` of a `Create`, is saved
embedded in its parent.

### Code layout

The parser, checks, path index, and placement are a pure module in
`@drfed/web`, exported as a subpath so that tests import it through the
package.  The CodeMirror component is a thin adapter over it.


Rationale
---------

Keeping semantic validation on the server satisfies the rule against a parallel
validation path and keeps the editor from rejecting what the server accepts.
The editor's own checks cover only what the server cannot see: syntax, and what
`JSON.parse` loses before the value reaches GraphQL, which are duplicate keys
and numbers that do not survive conversion.  These are warnings, not errors,
because the resulting value is still a valid request.

A spike ran 19 inputs through Momoa 3.3.16 and jsonc-parser 3.3.1 and compared
them with `JSON.parse`: nested activities, a standalone `Question`, duplicate
keys, trailing commas, comments, single quotes, `NaN`, leading zeros, raw
newlines in strings, a leading byte order mark, empty input, a top-level array,
a `__proto__` key, a large integer, and input with two errors.  Both parsers
accepted and rejected the same inputs as `JSON.parse`.  Momoa reported the
first error where `JSON.parse` did on all but one input, off by one column on a
leading zero.  It stops at the first error, which is enough because invalid
JSON is never submitted.  Momoa is 8.5 KB gzipped.

Momoa has no hooks into its grammar.  Its public interface offers the syntax
tree with ranges, `traverse()`, `iterator()`, and `evaluate()`, so every check
in this record runs on the tree after parsing.

Placing server diagnostics needs a path index that agrees with the value.
Building it on Momoa's tree lets the index pick the last of duplicate keys, as
`evaluate()` and `JSON.parse` do.  Server paths use source keys, so they match
the index without expanding terms.

CodeMirror 6 attaches diagnostics to ranges through `@codemirror/lint` and does
not depend on a UI framework, so it fits SolidStart.  The minimal set measured
341 KB minified and 111 KB gzipped, which is why it loads lazily on the editor
route only.  Constructing an `EditorView` on the server failed with
`document is not defined`, which is why the editor mounts on the client.

Discarding server diagnostics on every edit, and validating only on request,
keep the *Validated* state tied to the exact text the server read.  A preview
reads the database and issues a token for each call, and needs the actor and
resource declaration besides the text, so calling it while the user types would
cost requests without a matching benefit.

Removing a leading byte order mark on paste fixes a common artifact of copying
from files without changing content.  Undo restores it in one step, so the
removal is never silent or permanent.

Declaring only the root keeps the first version within [#141]'s title, which is
about building rather than editing resources, while still saving an activity
with a nested object and its extension fields intact.

Revisit this decision if:

 -  Momoa or another parser gains error recovery without cascading errors,
    which would allow reporting several syntax errors at once.
 -  A preview becomes cheap and independent of the resource declaration, which
    would make validation while typing reasonable.
 -  The acceptance criteria of [#141] come to require vocabulary hints, or
    nested documents declared as new resources.
 -  The bundle size of the editor route becomes a problem.


Alternatives considered
-----------------------

 -  *jsonc-parser.*  It is smaller, 3.6 KB gzipped, and recovers from errors,
    but its recovery cascaded into six errors for one raw newline in a string.
    Its `findNodeAtLocation()` returns the first of duplicate keys while
    `JSON.parse` keeps the last, so server diagnostics would land on the wrong
    member unless the index were rewritten anyway.  It also accepts comments
    and trailing commas unless told otherwise.
 -  *A parser written for DrFed.*  It would have to be checked again against
    the JSON grammar, escape handling, and error locations, with no feature
    that Momoa lacks.
 -  *Monaco.*  It is heavier, needs web workers, and is harder to keep out of
    server rendering in SolidStart.
 -  *A `textarea` with Shiki highlighting.*  It adds the fewest dependencies,
    but leaves cursor handling, scrolling, input method composition, and
    diagnostics to DrFed.
 -  *Validation while typing.*  Rejected for the request cost described in the
    rationale.
 -  *Keeping server diagnostics across edits, moved with the text and marked as
    stale.*  It would let a diagnostic outlive the text the server read and
    blur the meaning of *Validated*.
 -  *Reporting a pasted byte order mark as a syntax error with a fix.*  It adds
    a step for an artifact that carries no meaning.


Discussion history
------------------

 -  [#141] states the requirements, and [a comment on #141][#141-plan] planned
    an editor that reports syntax locations from its own parser and maps the
    semantic diagnostics of `validateDocument()` and `prepareDocument()` to
    field paths.
 -  [#206] exposed `previewLocalCreate` and `commitLocalCreate` in GraphQL.

[#141-plan]: https://github.com/fedify-dev/drfed/issues/141#issuecomment-6736620947
