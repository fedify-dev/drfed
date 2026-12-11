---
links:
  '#196': https://github.com/fedify-dev/drfed/issues/196
  '#212': https://github.com/fedify-dev/drfed/pull/212
---
 -  Added `@drfed/federation/delivery-plan` to plan, confirm, deliver, and
    recover the delivery of a saved activity, and `@drfed/models/delivery-plan`
    to store plans and dispatches. `planDelivery()` takes a `signal` that
    cancels planning before anything is stored, and the collections a plan
    traversed carry `itemCount`, the items listed, and `declaredTotalItems`,
    the `totalItems` declared. `withExtensionProperties()` makes a parsed
    activity carry the extension properties of its document when Fedify
    serializes it. [[#196], [#212] by ChanHaeng Lee]
