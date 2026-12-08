// DrFed: A web-based platform for developing and debugging ActivityPub apps
// Copyright (C) 2026 DrFed team
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

import { interpretDocument } from "@drfed/federation/document";
import {
  type CreateRequest,
  type EmbeddedSource,
  type JsonObject,
  type LocalWriteEnvironment,
  type LocalWriteError,
  type LocalWriteErrorType,
  type LocalWritePreview,
  type LocalWriteResult,
  type NewResource,
  type PreparedResource,
  type SavedResource,
  commitLocalWrite,
  generatePreviewKey,
  isLocalWriteError,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import type { FieldPath, NormalizationChange } from "@drfed/models/document";
import { type Uuid, validateUuid } from "@drfed/models/uuid";
import { decodeGlobalID } from "@pothos/plugin-relay";

import builder, { type UserContext } from "./builder.ts";
import { unreadableSources } from "./readable.ts";
import { Resource } from "./resource.ts";
import {
  DocumentDiagnostic,
  DocumentNode,
  ResourceRevision,
} from "./revision.ts";

const ACTOR_TYPENAME = "Actor";
const REVISION_TYPENAME = "ResourceRevision";

const CHANGE_TYPES = {
  add: "DocumentAddition",
  replace: "DocumentReplacement",
  remove: "DocumentRemoval",
} as const satisfies Record<NormalizationChange["operation"], string>;

const CHANGE_FIELDS = {
  reason: "A stable classification of the change.",
  path: "The source keys and list indexes of the changed value; `[]` is the root.",
  message: "For people; it may change.",
  before: "The value before the change.  A null is a JSON `null`.",
  after: "The value after the change.  A null is a JSON `null`.",
} as const;

const RESOURCE_FIELDS = {
  path: "The path of the document in the input's `document`; `[]` is the root.",
  generated:
    "Whether the server composed the resource rather than the input, as " +
    "the `Update` of an edit.  Always false for a creation.",
  iri: "The IRI the resource is saved under.",
} as const;

const INPUT_ARG = {
  description:
    "The resources to save.  Pass the same input to the preview and to " +
    "the commit.",
} as const;

const LocalWriteErrorCode = builder.enumType("LocalWriteErrorCode", {
  description:
    "Why a local write was refused.  Shared by every local write mutation, " +
    "so a code may name a failure of another operation.",
  values: {
    invalid_request: {
      description:
        "The input is malformed: a Relay ID, a path, a resource " +
        "descriptor, or a missing preview token.",
    },
    invalid_document: {
      description:
        "The document cannot be saved as submitted; `diagnostics` tell " +
        "why at submitted paths.",
    },
    actor_not_found: { description: "No actor has the ID." },
    actor_not_local: {
      description: "The actor is not an actor of a local instance.",
    },
    actor_deleted: { description: "The actor was deleted." },
    instance_expired: { description: "The actor's instance has expired." },
    not_instance_member: {
      description: "The viewer is not a member of the actor's instance.",
    },
    membership_pending: {
      description:
        "The viewer's membership of the actor's instance is not accepted yet.",
    },
    invalid_instance_host: {
      description: "The stored instance host cannot be parsed by this server.",
    },
    stale_preview: {
      description:
        "The preview token is invalid, expired, from another server " +
        "process, or for another account or input; preview again.",
    },
    revision_conflict: {
      description: "The object's current revision is not the expected one.",
    },
    resource_conflict: {
      description:
        "The resources were already saved, or an IRI names another kind " +
        "of resource; preview again.",
    },
    concurrent_write: {
      description:
        "A concurrent transaction aborted the commit to break a deadlock; " +
        "the same preview may be committed again.",
    },
    unsupported_edit: {
      description: "The object's current state cannot be changed safely.",
    },
    source_unavailable: {
      description:
        "A declared source revision is missing, not a snapshot of its " +
        "document, or one the viewer may not read, which are not told " +
        "apart.",
    },
  } satisfies Record<LocalWriteErrorType, object>,
});

const LocalResourceKind = builder.enumType("LocalResourceKind", {
  description:
    "What a new local resource is saved as.  It is stated, never inferred " +
    "from `type`, since a `Question` may be saved as either.",
  values: {
    object: { description: "An object." },
    activity: { description: "An activity." },
  } satisfies Record<NewResource["kind"], object>,
});

const NestedResourceRepresentation = builder.enumType(
  "NestedResourceRepresentation",
  {
    description: "How the saved parent of a nested new resource represents it.",
    values: {
      embedded: { description: "It keeps the document embedded." },
      reference: { description: "It replaces the document with its IRI." },
    } satisfies Record<NonNullable<NewResource["representation"]>, object>,
  },
);

const NewLocalResourceInput = builder.inputType("NewLocalResourceInput", {
  description: "A document of the input to save as a new local resource.",
  fields: (t) => ({
    path: t.field({
      type: "JSON",
      required: true,
      description:
        "The property names and list indexes leading to the document in " +
        "`document`; `[]` is the root.",
    }),
    kind: t.field({ type: LocalResourceKind, required: true }),
    representation: t.field({
      type: NestedResourceRepresentation,
      description:
        "Only for a nested resource; `embedded` when omitted.  Not " +
        "allowed for the root.",
    }),
  }),
});

const EmbeddedRevisionSourceInput = builder.inputType(
  "EmbeddedRevisionSourceInput",
  {
    description:
      "The stored revision an embedded document was derived from, such as " +
      "a loaded `Note` changed for an experiment.",
    fields: (t) => ({
      path: t.field({
        type: "JSON",
        required: true,
        description:
          "The path in `document` of an embedded document with an `id`, " +
          "neither a `Link` nor a new resource of the input.",
      }),
      revisionId: t.id({
        required: true,
        description: "The `ResourceRevision` the document was derived from.",
      }),
    }),
  },
);

const LocalCreateInput = builder.inputType("LocalCreateInput", {
  description:
    "New local resources to save without sending them: an object alone, an " +
    "activity, or an activity with new nested resources.  A preview and its " +
    "commit take the same input.",
  fields: (t) => ({
    actorId: t.id({
      required: true,
      description:
        "The local `Actor` that authors every new resource.  The viewer " +
        "must be an accepted member of its instance.",
    }),
    document: t.field({
      type: "JSON",
      required: true,
      description: "The parsed JSON-LD document; a JSON object.",
    }),
    resources: t.field({
      type: [NewLocalResourceInput],
      required: true,
      description:
        "The documents to save as new resources.  Must name the root, `[]`.",
    }),
    sources: t.field({
      type: [EmbeddedRevisionSourceInput],
      description:
        "Where embedded documents that are not new resources came from.",
    }),
  }),
});

type LocalCreateInputShape = typeof LocalCreateInput.$inferInput;

const LocalWriteFailureRef =
  builder.objectRef<LocalWriteError>("LocalWriteFailure");
LocalWriteFailureRef.implement({
  description: "Why a local write saved nothing.",
  fields: (t) => ({
    code: t.expose("type", {
      type: LocalWriteErrorCode,
      description: "Use this for decisions rather than `message`.",
    }),
    message: t.exposeString("message", {
      description: "For people; it may change.",
    }),
    diagnostics: t.field({
      type: [DocumentDiagnostic],
      description:
        "Document findings at submitted paths, for `invalid_document`, and " +
        "the paths of declared sources, for `source_unavailable`.",
      resolve: (error) => error.diagnostics,
    }),
  }),
});

const DocumentChange = builder
  .interfaceRef<NormalizationChange>("DocumentChange")
  .implement({
    description:
      "A difference between the submitted document and the one a commit " +
      "saves, such as a generated `id` or `published`.",
    resolveType: (change) => CHANGE_TYPES[change.operation],
    fields: (t) => ({
      reason: t.exposeString("reason", { description: CHANGE_FIELDS.reason }),
      path: t.expose("path", { type: "JSON", description: CHANGE_FIELDS.path }),
      message: t.exposeString("message", {
        description: CHANGE_FIELDS.message,
      }),
    }),
  });

type ChangeOf<Operation extends NormalizationChange["operation"]> = Extract<
  NormalizationChange,
  { readonly operation: Operation }
>;

builder.objectRef<ChangeOf<"add">>(CHANGE_TYPES.add).implement({
  description: "A value the server adds.",
  interfaces: [DocumentChange],
  fields: (t) => ({
    after: t.expose("after", {
      type: "JSON",
      nullable: true,
      description: CHANGE_FIELDS.after,
    }),
  }),
});

builder.objectRef<ChangeOf<"replace">>(CHANGE_TYPES.replace).implement({
  description: "A value the server replaces.",
  interfaces: [DocumentChange],
  fields: (t) => ({
    before: t.expose("before", {
      type: "JSON",
      nullable: true,
      description: CHANGE_FIELDS.before,
    }),
    after: t.expose("after", {
      type: "JSON",
      nullable: true,
      description: CHANGE_FIELDS.after,
    }),
  }),
});

builder.objectRef<ChangeOf<"remove">>(CHANGE_TYPES.remove).implement({
  description: "A value the server removes.",
  interfaces: [DocumentChange],
  fields: (t) => ({
    before: t.expose("before", {
      type: "JSON",
      nullable: true,
      description: CHANGE_FIELDS.before,
    }),
  }),
});

const PreparedLocalResourceRef = builder.objectRef<PreparedResource>(
  "PreparedLocalResource",
);
PreparedLocalResourceRef.implement({
  description: "A resource as the commit of the same preview saves it.",
  fields: (t) => ({
    path: t.expose("path", { type: "JSON", description: RESOURCE_FIELDS.path }),
    kind: t.expose("kind", { type: LocalResourceKind }),
    generated: t.exposeBoolean("generated", {
      description: RESOURCE_FIELDS.generated,
    }),
    uuid: t.expose("id", {
      type: "UUID",
      description: "The UUID allocated to the resource.",
    }),
    iri: t.expose("iri", { type: "URL", description: RESOURCE_FIELDS.iri }),
    document: t.field({
      type: "JSON",
      description:
        "The complete document to save, `bto` and `bcc` included, with " +
        "nested new resources replaced by their IRIs where requested.",
      resolve: (resource) => resource.document,
    }),
    root: t.field({
      type: DocumentNode,
      nullable: true,
      description:
        "`document` read by meaning, its addressing and relations " +
        "included, as `ResourceRevision.root` reads it once saved.  Its " +
        "`source` fields stay null until the commit records them.",
      resolve: (resource) => interpretDocument(resource.document)?.[0] ?? null,
    }),
  }),
});

const LocalCreatePreviewRef =
  builder.objectRef<LocalWritePreview>("LocalCreatePreview");
LocalCreatePreviewRef.implement({
  description:
    "What a commit with `token` and the same input saves.  The preview " +
    "wrote nothing and grants no permission.",
  fields: (t) => ({
    token: t.exposeString("token", {
      description:
        "Pass to `commitLocalCreate` with the same input, within an hour.",
    }),
    resources: t.field({
      type: [PreparedLocalResourceRef],
      description: "The new resources, the root last.",
      resolve: (preview) => preview.resources,
    }),
    changes: t.field({
      type: [DocumentChange],
      description:
        "Every difference between the submitted and saved documents.",
      resolve: (preview) => preview.changes,
    }),
    diagnostics: t.field({
      type: [DocumentDiagnostic],
      description: "Warnings at submitted paths; they do not block a commit.",
      resolve: (preview) => preview.diagnostics,
    }),
  }),
});

const SavedLocalResourceRef =
  builder.objectRef<SavedResource>("SavedLocalResource");
SavedLocalResourceRef.implement({
  description: "A resource a commit saved, with its first revision.",
  fields: (t) => ({
    path: t.expose("path", { type: "JSON", description: RESOURCE_FIELDS.path }),
    kind: t.expose("kind", { type: LocalResourceKind }),
    generated: t.exposeBoolean("generated", {
      description: RESOURCE_FIELDS.generated,
    }),
    iri: t.expose("iri", { type: "URL", description: RESOURCE_FIELDS.iri }),
    resource: t.field({
      type: Resource,
      description: "The saved resource.",
      resolve: async (saved, _, ctx) =>
        await ctx.db.query.resources.findFirst({ where: { id: saved.id } }),
    }),
    revision: t.field({
      type: ResourceRevision,
      description: "The revision the commit saved.",
      resolve: async (saved, _, ctx) =>
        await ctx.db.query.resourceRevisions.findFirst({
          where: { id: saved.revisionId },
        }),
    }),
  }),
});

const LocalCreateCommitRef =
  builder.objectRef<LocalWriteResult>("LocalCreateCommit");
LocalCreateCommitRef.implement({
  description:
    "The resources a commit saved.  It added nothing to an outbox and " +
    "scheduled no delivery.",
  fields: (t) => ({
    resources: t.field({
      type: [SavedLocalResourceRef],
      description: "In the order of the preview's resources.",
      resolve: (result) => result.resources,
    }),
  }),
});

const LocalCreatePreviewResult = builder.unionType("LocalCreatePreviewResult", {
  types: [LocalCreatePreviewRef, LocalWriteFailureRef],
  resolveType: (value) =>
    isLocalWriteError(value) ? LocalWriteFailureRef : LocalCreatePreviewRef,
});

const LocalCreateCommitResult = builder.unionType("LocalCreateCommitResult", {
  types: [LocalCreateCommitRef, LocalWriteFailureRef],
  resolveType: (value) =>
    isLocalWriteError(value) ? LocalWriteFailureRef : LocalCreateCommitRef,
});

const invalidRequest = (message: string): LocalWriteError => ({
  type: "invalid_request",
  message,
  diagnostics: [],
});

/**
 * Decodes the Relay ID of a node of the given type.
 * @returns The UUID, or null for a malformed ID or one of another type.
 */
function decodeUuid(id: string, typename: string): Uuid | null {
  try {
    const decoded = decodeGlobalID(id);
    return decoded.typename === typename && validateUuid(decoded.id)
      ? decoded.id
      : null;
  } catch {
    return null;
  }
}

/**
 * Turns the GraphQL input into the request the write operations take, so
 * that a preview and its commit bind the same request.
 * @returns The request, or why the input is malformed.
 */
function toCreateRequest(
  input: LocalCreateInputShape,
): CreateRequest | LocalWriteError {
  const actorId = decodeUuid(input.actorId, ACTOR_TYPENAME);
  if (actorId == null) {
    return invalidRequest(`actorId is not the ID of an ${ACTOR_TYPENAME}.`);
  }
  const sources: EmbeddedSource[] = [];
  for (const [index, source] of (input.sources ?? []).entries()) {
    const revisionId = decodeUuid(source.revisionId, REVISION_TYPENAME);
    if (revisionId == null) {
      return invalidRequest(
        `sources[${index}].revisionId is not the ID of a ${REVISION_TYPENAME}.`,
      );
    }
    sources.push({ path: source.path as FieldPath, revisionId });
  }
  return {
    operation: "create",
    actorId,
    document: input.document as JsonObject,
    resources: input.resources.map(
      ({ path, kind, representation }): NewResource => ({
        path: path as FieldPath,
        kind,
        ...(representation == null ? {} : { representation }),
      }),
    ),
    ...(input.sources == null ? {} : { sources }),
  };
}

function principalOf(ctx: UserContext): { readonly accountId: Uuid } {
  if (ctx.account == null) {
    throw new Error("You must be authenticated to save local resources.");
  }
  return { accountId: ctx.account.id };
}

// The key of contexts that bring none, made on first use.
let processPreviewKey: Promise<CryptoKey> | undefined;

/**
 * Builds the environment of the write operations from the context: its own
 * preview key, or else the process's.
 * @returns The environment.
 */
async function environmentOf(ctx: UserContext): Promise<LocalWriteEnvironment> {
  const previewKey =
    ctx.previewKey == null
      ? (processPreviewKey ??= generatePreviewKey())
      : ctx.previewKey();
  return {
    db: ctx.db,
    federation: ctx.federation,
    rootOrigin: ctx.rootOrigin,
    previewKey: await previewKey,
  };
}

// A commit's check locks what it decides by in the commit's transaction.
const sourceCheck = (ctx: UserContext) => ({
  unreadableRevisions: unreadableSources(ctx.db, principalOf(ctx).accountId),
});

builder.mutationFields((t) => ({
  previewLocalCreate: t.field({
    type: LocalCreatePreviewResult,
    description:
      "Shows what `commitLocalCreate` would save for the input: the " +
      "prepared documents with their IRIs and timestamps, the changes the " +
      "server makes, and diagnostics, with a token that commits exactly " +
      "them.  It writes nothing.",
    authScopes: { authenticated: true },
    args: {
      input: t.arg({ type: LocalCreateInput, required: true, ...INPUT_ARG }),
    },
    async resolve(_parent, { input }, ctx) {
      const principal = principalOf(ctx);
      const request = toCreateRequest(input);
      if (isLocalWriteError(request)) return request;
      const outcome = await previewLocalWrite(
        await environmentOf(ctx),
        principal,
        request,
        sourceCheck(ctx),
      );
      return outcome.ok ? outcome.preview : outcome.error;
    },
  }),
  commitLocalCreate: t.field({
    type: LocalCreateCommitResult,
    description:
      "Saves the resources a preview of the same input showed, checking " +
      "permission and sources again.  It never adds an outbox item nor " +
      "schedules delivery, and saves nothing when any resource fails.",
    authScopes: { authenticated: true },
    args: {
      input: t.arg({ type: LocalCreateInput, required: true, ...INPUT_ARG }),
      previewToken: t.arg.string({
        required: true,
        description: "The `token` of the preview of the same input.",
      }),
    },
    async resolve(_parent, { input, previewToken }, ctx) {
      const principal = principalOf(ctx);
      const request = toCreateRequest(input);
      if (isLocalWriteError(request)) return request;
      const outcome = await commitLocalWrite(
        await environmentOf(ctx),
        principal,
        request,
        {
          ...sourceCheck(ctx),
          previewToken,
        },
      );
      return outcome.ok ? outcome.result : outcome.error;
    },
  }),
}));
