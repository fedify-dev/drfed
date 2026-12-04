---
links:
  '#186': https://github.com/fedify-dev/drfed/issues/186
  '#189': https://github.com/fedify-dev/drfed/pull/189
---
 -  Added the `@drfed/vocab` package, whose `knownProperties` catalog
    gives a label, a description, and a link to the definition of
    every property of the Activity Streams namespace and of the extension
    properties major fediverse implementations send, keyed by absolute property
    IRI.  Descriptions are CommonMark, followed by the definitions of the
    links they use.  Entries also give the declared range and whether multiple
    values are allowed when the vocabulary defines them, and looking up an
    unlisted IRI returns `undefined`.  Localized text is keyed by language tag
    in the form `parseLanguageTag()` gives, the base name of a minimized locale
    such as `zh-TW` for `zh-Hant-TW`, and describes each of the 675 tags in
    `KNOWN_LANGUAGE_TAGS`, such as `ko`, as a property.
    [[#186], [#189] by ChanHaeng Lee]
