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
    a delivery recorded but not yet handed to the queue counts as `reserved`,
    and `ActivityDelivery.enqueued` tells when it was handed over.
    An activity or a plan the viewer may not read fails as one that does not
    exist. Extension properties are sent with the meaning they were saved
    with, on the activity and on what it embeds, spelled with full IRIs under
    Fedify's `@context`; a term no context defines and a type Fedify does not
    know are not sent. `ActivityDelivery.payload` holds the document that
    was. [[#196], [#212] by ChanHaeng Lee]
