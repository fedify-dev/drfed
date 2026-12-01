@drfed/vocab
============

Vocabulary metadata for [DrFed]: what the properties of ActivityStreams,
ActivityPub, and the extensions fediverse implementations send mean, keyed by
absolute property IRI, with the tools that check it against what the
vocabularies publish.

[DrFed]: https://drfed.org/


Known properties
----------------

`@drfed/vocab/known-properties`, also exported from `@drfed/vocab`, exports
`knownProperties`, a catalog of property metadata for the structured editors
(#140), with the `KnownProperty`, `KnownProperties`, and `LocalizedText`
types.  Entries are keyed by absolute property IRI, so a lookup needs neither a
document context nor a Fedify schema:

~~~~ ts
import { knownProperties } from "@drfed/vocab/known-properties";

const actor = knownProperties["https://www.w3.org/ns/activitystreams#actor"];
console.log(actor?.label.en); // "Actor"
~~~~

Each entry has a `label` and a `description` keyed by language tag, always
with English text under `en`, and a `source` link to the property's
definition.  `range` lists the types and datatypes the vocabulary declares, a
value being one of them, and `multiple` says whether it allows more than one
value; both are absent when the vocabulary does not say, and an absent
`multiple` does not mean single-valued.  Terms that share a label but expand to
different IRIs are separate entries.

The catalog is not a validation rule.  An unlisted IRI returns `undefined`,
which only means there is no metadata for it, and a listed entry does not mean
that the document checker accepts every value its range allows.  The catalog
holds every property term of the Activity Streams namespace that its context
gives an IRI, and the extension properties that Mastodon, Misskey, GoToSocial,
Pleroma, Akkoma, Lemmy, PieFed, Mbin, Pixelfed, and Loops send.  The object and
its entries are frozen, and the object has no prototype.

`mise run update:known-properties` adds a property term of the Activity
Streams namespace that the catalog lacks, as described under
[namespace checks](#namespace-checks).  To add any other entry or change one,
edit *src/properties.yaml*:

 -  Key the entry by the IRI the vocabulary's context produces, written out in
    full.  For an implementation's extension, that is the IRI its own
    `@context` produces, which can differ from what a specification suggests.
 -  Take `range` and `multiple` only from a formal definition, not from a
    context's `@type` coercion or a parser's behavior.  A vocabulary that
    only suggests types, as schema.org and Dublin Core do with
    `rangeIncludes`, gives all of them, even those that implementations do
    not send; `range` does not tell a stated range from a suggested one.
 -  For a property the Activity Vocabulary or ActivityPub defines, keep the
    definition's text in `description` as it is written, including its
    citations and errors; `mise run update:known-properties` writes it.
 -  Link `source` to the definition, or, when there is none, to the
    implementation's federation documentation or source.

The build validates the file against *src/properties.schema.yaml*
and fails on duplicate keys, keys written as YAML aliases, keys that are not
absolute IRIs, missing English text, text of whitespace alone, and languages
not written as the language tags `parseLanguageTag()` gives, such as `fr_CA`
for `fr-CA` or `en-US` for `en`.
`@drfed/vocab/known-properties` contains the validated data only, not the YAML
files or a YAML parser.


Language tags
-------------

`@drfed/vocab/language-tag`, also exported from `@drfed/vocab`, exports the
`LanguageTag` type that keys `LocalizedText`, and two functions:

 -  `parseLanguageTag()` reduces a language tag to the base name of its
    minimized locale, as `new Intl.Locale(tag).minimize().baseName` gives, or
    returns `null` when the runtime's locale parser rejects it.  `EN-us`
    becomes `en`, `zh-Hant-TW` becomes `zh-TW`, and `fr_CA` and grandfathered
    tags such as `i-klingon` give `null`.
 -  `isLanguageTag()` tells whether a value is already in that form.

`KNOWN_LANGUAGE_TAGS` lists 675 tags: the minimized forms of the two-letter
language subtags that the [IANA Language Subtag Registry] lists without
deprecation and of the locales that [CLDR] lists as available, such as `zh-TW`
for `zh-Hant`.  `LocalizedText` has a property for each of them, described
with the language it names in `KnownLocalizedText`, and takes any other
string as a key too, such as `ko-JP`.  The catalog writes its languages in
the form `parseLanguageTag()` gives, so look up a tag that may not be in that
form with the tag it returns:

~~~~ ts
import { knownProperties, parseLanguageTag } from "@drfed/vocab";

const actor = knownProperties["https://www.w3.org/ns/activitystreams#actor"];
console.log(actor?.label.ko);

const tag = parseLanguageTag("zh-Hant-TW"); // "zh-TW"
console.log(tag == null ? undefined : actor?.label[tag]);
~~~~

If a tag is missing from the list, issues and contributions are welcome.

The form follows the likely subtags of the runtime's locale data, so another
version of Node.js may minimize a tag differently.

[IANA Language Subtag Registry]: https://www.iana.org/assignments/language-subtag-registry/language-subtag-registry
[CLDR]: https://github.com/unicode-org/cldr-json/blob/main/cldr-json/cldr-core/availableLocales.json


Namespace checks
----------------

`mise run check:known-properties` fetches what the namespaces of the
entries publish and compares the entries with it, and
`mise run update:known-properties` writes the values they give into
*src/properties.yaml*, rewriting only the lines of the fields it changes, and
adds the terms of the Activity Streams namespace that the catalog lacks.  Both
need network access, and retry a request three times when it fails for a
network problem: its connection fails or breaks, it times out, or it is
answered 408, 429, 500, 502, 503, or 504.  On GitHub Actions, where
`GITHUB_ACTIONS` is `true`, the check also reads an answer of 403 as a network
problem, since some namespace hosts refuse its runners although they answer
the same request elsewhere.  A namespace whose documents still cannot be
fetched is skipped; the check warns with their URLs and passes, and
the update lists them as left for a person to resolve.  Any other failure, such
as a URL that is not HTTP or HTTPS, fails the namespace.  The update lists what
no value can fix, such as an IRI that its namespace does not define, and leaves
a field alone when two namespaces give different values for it, even when the
entry has one of them.  It writes nothing when the result would not pass the
schema.  Each namespace is listed in *tools/namespaces.mts* with the kind that
reads what it publishes:

 -  Activity Streams: every entry whose `source` is the Activity Vocabulary or
    ActivityPub, including `ldp:inbox`, is read from
    <https://www.w3.org/ns/activitystreams> and the definitions it links its
    terms to.  The IRI must be a property term of the namespace, and the
    definition gives `description`, unless `source` points to the definition
    of another term.  An ActivityPub definition is an item of a definition
    list or, as for `source` and `likes`, a section of its own whose heading
    names the property or its collection; a section gives the text of its
    paragraphs, without its examples and notes.  An Activity Vocabulary
    definition also gives `multiple`, the anchor of `source`, and `range`: the
    IRIs of its types, an ordered list of them read as its members, or none
    when the range is only prose such as `MIME Media Type`.  A quoted value
    such as `"cm"` is read as `xsd:string`, and a restricted datatype such as
    `xsd:float [>= 0.0f]` as its datatype.  A range with a type the context
    gives no IRI for, or with prose beside types, is reported and not
    checked.  The catalog must hold every property term of the namespace that
    the context gives an IRI, and the check fails on one it lacks.  The
    update adds it with the values of the definition the namespace links it
    to, or of the term's only ActivityPub definition when the link points
    elsewhere, as it does for `source`, and with a label made of the term,
    such as `In reply to` for `inReplyTo` and `Proxy URL` for `proxyUrl`.  It
    adds the entries after the last one the namespace covers, from where they
    may be moved.  A term without such a definition, such as `uploadMedia`,
    which ActivityPub does not define, is listed for a person to add.
 -  A JSON-LD context, such as GoToSocial's: a term of the context must expand
    to the entry's IRI.  It gives no values.
 -  An RDF vocabulary in JSON-LD or Turtle, such as vCard: the vocabulary must
    define the IRI.  An `rdfs:range` gives `range`, and without one, every type
    that `schema:rangeIncludes` or `dcam:rangeIncludes` suggests does.  An
    `owl:FunctionalProperty` gives `multiple: false`.  A `range` or a
    `multiple: false` of an entry that the vocabulary does not declare is
    reported, never removed, unless the namespace's `definedElsewhere` lists
    it, as for the range ActivityPub gives `ldp:inbox`.
 -  An HTML page that documents each term under an anchor, such as Misskey's:
    `source` must point to an anchor of the page.  It gives no values.

To check another namespace, add it to that list.  The check prints the
namespaces of the entries that no listed namespace covers, and a comment in
the same file records why each of them cannot be checked: some IRIs are
identifiers that were never meant to resolve, and others answer 404.

The check fails when a namespace changes what it publishes, such as the text
of a definition or the anchor of a term, even on a pull request that does not
touch the catalog.  This is deliberate: the catalog follows its namespaces, and
a difference means the catalog no longer does.  Resolve such a failure before
other work, with `mise run update:known-properties` or by changing the entry or
the namespace list, and commit the result as a change of its own.

Besides the two commands, that list, and the catalog paths they share,
*tools/* holds what the commands run, tested next to it: the parsers of what
namespaces publish, the kinds of namespace above, `collectReports()`, which
fetches with the retries above and takes a `fetch` and a `sleep` to use instead
of the global ones, `summarizeReports()`, which decides what the check prints
and whether it passes, `planUpdate()`, and `updateCatalog()` and
`addEntries()`, which rewrite the catalog's text.  None of these modules reads
or writes a file or loads a remote JSON-LD context.  *tools/compile.mts* is the
build's part: the `tsdown` plugin that validates *src/properties.yaml* against
its schema and turns it into a module, and `compileCatalog()`, which the
commands also use to validate the catalog.  *tools/* is not published, so the
parsers it uses stay development dependencies.
