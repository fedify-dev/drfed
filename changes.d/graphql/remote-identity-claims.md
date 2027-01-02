---
links:
  '#141': https://github.com/fedify-dev/drfed/issues/141
---
 -  `previewLocalCreate`, `commitLocalCreate`, and local edits now refuse a
    document that speaks for an identity on another server.  An `actor` or
    `attributedTo` value off DrFed instance hosts is allowed only in an
    embedded document whose `id` names a registered resource of a known kind,
    and an embedded copy of a remote document must have such an `id`; a node
    object with only an `id` and a type, or a `Link`, is not a copy.  The
    refusals are an `invalid_document` failure with the new
    `unauthorized_remote_identity` and `unknown_remote_resource` diagnostic
    reasons in the `authority` category.  [[#141]]
