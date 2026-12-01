@drfed/vocab
============

Vocabulary metadata for [DrFed]: what the properties of ActivityStreams,
ActivityPub, and the extensions fediverse implementations send mean, keyed by
absolute property IRI.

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
definition.  A `label` is plain text, and a `description` is [CommonMark]
followed by the link reference definitions of the labels it uses, so that it
renders on its own with any CommonMark renderer.  `range` lists the types and
datatypes the vocabulary declares, a value being one of them, and `multiple`
says whether it allows more than one value; both are absent when the vocabulary
does not say, and an absent `multiple` does not mean single-valued.  Terms that
share a label but expand to different IRIs are separate entries.

The catalog is not a validation rule.  An unlisted IRI returns `undefined`,
which only means there is no metadata for it, and a listed entry does not mean
that the document checker accepts every value its range allows.  The catalog
holds every property term of the Activity Streams namespace that its context
gives an IRI, and the extension properties that Mastodon, Misskey, GoToSocial,
Pleroma, Akkoma, Lemmy, PieFed, Mbin, Pixelfed, and Loops send.  The object and
its entries are frozen, and the object has no prototype.

To add an entry or change one, edit *src/properties.yaml*:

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
    citations and errors, and link its citations, such as `[BCP47]`, through
    *src/links.yaml*.
 -  Write `description` in CommonMark, and link only through a label of
    *src/links.yaml*, as in `[5.2 Inbox][ActivityPub inbox]`,
    `[ActivityPub inbox][]`, or `[BCP47]`.  Add a label there for a URL that
    is not listed yet.  Escape a bracket that is not part of a link, as in
    `\[sic\]`.
 -  Link `source` to the definition, or, when there is none, to the
    implementation's federation documentation or source.

The build validates the file against *src/properties.schema.yaml*
and fails on duplicate keys, keys written as YAML aliases, keys that are not
absolute IRIs, missing English text, text of whitespace alone, and languages
not written as the language tags `parseLanguageTag()` gives, such as `fr_CA`
for `fr-CA` or `en-US` for `en`.  It validates *src/links.yaml* against
*src/links.schema.yaml*, and fails on two labels that CommonMark matches as
one, such as `BCP47` and `bcp47`, a label that no description uses, and a
description that links other than through a label of the list: with a label
the list lacks, an unescaped bracket, an inline link, an autolink, or a link
reference definition of its own.  `@drfed/vocab/known-properties` contains
the validated data only, not the YAML files, a YAML parser, or a Markdown
parser.

[CommonMark]: https://commonmark.org/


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


Build tools
-----------

*tools/compile.mts* is the build's part: the `tsdown` plugin that compiles
*src/properties.yaml* with *src/links.yaml* and their schemas into a module,
and `compileCatalog()`, which does the compilation.  *tools/links.mts*
resolves the link references of the descriptions.  *tools/* is not published,
so the parsers it uses stay development dependencies.
