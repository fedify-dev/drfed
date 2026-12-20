---
links:
  '#196': https://github.com/fedify-dev/drfed/issues/196
  '#212': https://github.com/fedify-dev/drfed/pull/212
---
 -  Added `planActivityDelivery`, `sendActivity`, and
    `cancelActivityDeliveryPlan` to send a saved activity in two steps. A plan
    shows the destinations, their recipients, the collections traversed, and
    what could not be resolved before anything is sent, and may override the
    addressing without changing the document. Each traversed collection
    shows its `itemCount`, the items it listed, beside its
    `declaredTotalItems`, the `totalItems` it declared, so that a difference
    between them is visible. Sending takes an
    `idempotencyKey`, happens once per activity, and returns an
    `ActivityDispatch` with the number of destinations by delivery status;
    a `queued` delivery whose hand-over to the queue is not recorded counts as
    `reserved`, even if the queue has it, and `ActivityDelivery.enqueued`
    tells when it was handed over.
    An activity or a plan the viewer may not read fails as one that does not
    exist, except that a plan's author who may no longer send as its actor
    gets that failure, such as `not_instance_member`. Extension properties are
    sent with the meaning they were saved with, on the activity and on what it
    embeds, spelled with full IRIs under Fedify's `@context`; a term no context
    defines and a type Fedify does not know are not sent. When the document
    cannot be expanded offline, no extension property is sent, and a property
    Fedify refuses is sent only as Fedify parsed it, so one Fedify does not
    know is left out; both are logged as warnings. `ActivityDelivery.payload`
    holds the document as it was serialized before signing.
    [[#196], [#212] by ChanHaeng Lee]
