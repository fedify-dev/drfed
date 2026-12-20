---
added: 2026-12-17
updated: 2026-12-20
decision-makers:
  - name: ChanHaeng Lee
    email: 2chanhaeng@fedify.org
    website: https://chomu.dev/
    fediverse: "acct:2chanhaeng@hackers.pub"
    github: 2chanhaeng
  - name: Hong Minhee
    email: hongminhee@fedify.org
    website: https://hongminhee.org/
    fediverse: "acct:hongminhee@hollo.social"
    github: dahlia
related:
  - ./0001-confirmed-delivery-plans.md
---

ADR 0003: Sending documents through Fedify
==========================================

Context and problem
-------------------

DrFed stores the document a developer saved, with whatever extension
properties and inline contexts it uses, and a confirmed plan
([ADR 0001](./0001-confirmed-delivery-plans.md)) sends that revision.
Fedify's `Context.sendActivity()`, which signs and delivers an activity, does
not send a stored document as it is:

 -  It requires an activity with an `id` and an `actor`, so the document has
    to be parsed with `parseVocab()`.  Some documents that DrFed's validator
    accepts cannot be parsed, such as one with a `Link` in `object`.
 -  It attaches an integrity proof and serializes the activity with
    `toJsonLd({ format: "compact" })` from the properties Fedify knows.  On
    Fedify 2.4.3, 2.4.6, and 2.5.0-dev.2887, terms defined by the document's
    own context, compact and full IRI keys, and nested extension objects were
    dropped from the activity and its embedded objects, and the document's
    `@context` was replaced by Fedify's.

`Context.forwardActivity()`, from an outbox listener, sends the document byte
for byte, but without `signature` or `proof`, and with an HTTP signature only
when the actor has an RSA key.

A debugging tool that drops the properties a developer is testing does not
send what the developer meant to send.


Decision
--------

 -  A planned activity is sent with `Context.sendActivity()`.  The activity
    is built from the plan's revision with `publicDocument()` and
    `parseVocab()`, and the document's expanded properties are written back
    onto it with Fedify's `withRawProperty()` before sending.  Extension
    properties of the activity and of the objects embedded in it are sent.
 -  The sent document means what the saved one means, without `bto` and
    `bcc`, but is not spelled the same: unknown properties are written under
    their full IRIs, the `@context` is Fedify's, and known values are written
    Fedify's way, such as a time in UTC.
 -  A term that no context defines and an unknown type beside a type Fedify
    knows are not sent.  A property Fedify refuses to decode is sent only as
    Fedify parsed it.  When the document cannot be expanded offline, no
    extension property is sent.  The last two are logged as warnings.
 -  A document Fedify cannot parse is refused when planning, as
    `unsendable_document`.
 -  `ActivityDelivery.payload` holds the document as it was serialized before
    it was handed to Fedify, so before signing, and it stays when the hand-over
    fails.  Comparing it
    with the plan's revision shows what Fedify changed.
 -  DrFed depends on Fedify 2.5, which adds raw property readers
    ([fedify#1356]) and writers ([fedify#1420]).  Until Fedify 2.5.0 is
    released, every Fedify package comes from one development build in the
    pnpm catalog, `2.5.0-dev.2894`, and the Fedify CLI that mise installs
    follows it.  The catalog moves to Fedify 2.5.0 before DrFed 0.2.0 is
    released.

[fedify#1356]: https://github.com/fedify-dev/fedify/pull/1356
[fedify#1420]: https://github.com/fedify-dev/fedify/pull/1420


Rationale
---------

`Context.sendActivity()` keeps every signature.  Most receivers refuse a
delivery without them, so a byte-for-byte copy that most servers reject would
show a developer less than a signed document with the same meaning.  It is
also what the existing `deliverActivity()` uses, so ad hoc and planned sends
leave the same kind of record ([federation design][federation-design]).

Fedify 2.5 keeps the properties it does not know when it parses a document,
and serializes those written back with `withRawProperty()`.  Writing back the
expanded document restores the meaning of the saved document, extension
properties of embedded objects included, instead of documenting their loss.
Fedify 2.5.0 is planned for release before DrFed 0.2.0, so DrFed can depend on
a development build now and switch to the release before shipping
([Fedify 2.5 suggestion][fedify-review]).

Refusing an unparsable document when planning tells the developer before
confirming, not through a failed delivery.  Keeping the sent document on the
delivery makes the change of spelling visible instead of hiding it.

The design has costs:

 -  A receiver reads full IRIs and Fedify's context rather than the saved
    text, so how a receiver handles one particular spelling cannot be tested
    through plans.
 -  A development build of Fedify is a dependency until 2.5.0 is released.
    The build in use throws on an inbox request whose JSON holds a lone
    surrogate or a number beyond the double range, and DrFed answers it with
    500 where Fedify 2.4.3 answered 202 ([fedify#1483], fixed by
    [fedify#1484]).  Three tests of such requests are skipped until the
    catalog names a build with the fix.
 -  Before DrFed 0.2.0, the catalog, `minimumReleaseAgeExclude`, and the
    overrides for `@logtape/testing` have to move to the release.

Revisit this decision when:

 -  Fedify can send a stored document as it is, with every signature.
 -  Fedify 2.5.0 changes the raw property API, or loses properties that the
    development build kept.
 -  Developers need to test how receivers handle a particular spelling of a
    document.

[federation-design]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7587316654
[fedify-review]: https://github.com/fedify-dev/drfed/issues/196#issuecomment-7616202703
[fedify#1483]: https://github.com/fedify-dev/fedify/issues/1483
[fedify#1484]: https://github.com/fedify-dev/fedify/pull/1484


Alternatives considered
-----------------------

 -  *`Context.forwardActivity()` from an outbox listener.*  It sends the
    stored bytes, but without `signature` or `proof`, and with an HTTP
    signature only for an actor with an RSA key.  Most receivers would refuse
    such deliveries ([federation design][federation-design]).
 -  *Stay on Fedify 2.4.3 and document the loss.*  The
    [federation design][federation-design] chose this, leaving the delivery
    record to show the document after the loss.  It was replaced before
    implementation, once Fedify's 2.5 development builds had the raw property
    API ([Fedify 2.5 suggestion][fedify-review]).
