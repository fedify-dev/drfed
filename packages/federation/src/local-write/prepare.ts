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

import {
  ADDRESSING_PROPERTIES,
  type AuthorityReason,
  DIAGNOSTIC_REASONS,
  type Diagnostic,
  type DocumentAuthority,
  type DocumentNode,
  type ExtensionNode,
  type FieldPath,
  type JsonValue,
  type NormalizationChange,
  type ServerOwnedField,
  describeDocument,
  prepareDocument,
  validateDocument,
} from "@drfed/models/document";
import type { AddressingOccurrence } from "@drfed/models/resource";
import type { RevisionRelationInput } from "@drfed/models/resource-revision";
import { type Uuid, uuidV7, validateUuid } from "@drfed/models/uuid";
import type { Federation } from "@fedify/fedify";
import { Object as APObject, Activity, Create } from "@fedify/vocab";

import {
  RELATION_PROPERTIES,
  interpretDocument,
  valueAt,
} from "../document/interpret.ts";
import { classifyHost } from "../origin.ts";
import type { WritingActor } from "./actor.ts";
import { effectiveContext, pathKey } from "./context.ts";
import { type SourceRevision, checkSources } from "./embedding.ts";
import { type Allocation, toMicroseconds } from "./token.ts";
import {
  type CreateRequest,
  type JsonObject,
  type LocalWriteError,
  type NewResource,
  type PreparedResource,
  writeError,
} from "./types.ts";

const ACTIVITY_STREAMS = "https://www.w3.org/ns/activitystreams";
const QUESTION_TYPE = `${ACTIVITY_STREAMS}#Question`;
const CREATE_TYPE = `${ACTIVITY_STREAMS}#Create`;
/** Activity relations whose embedded documents may become new resources. */
const NESTING_PROPERTIES: ReadonlySet<string> = new Set([
  "object",
  "target",
  "origin",
  "result",
  "instrument",
]);

/** Database answers the preparation needs about local identities. */
export interface IdentityLookups {
  /** The IRIs that name live local actors of the acting actor's instance. */
  localActors(iris: readonly string[]): Promise<ReadonlySet<string>>;
  /** The IRIs that are registered resources. */
  registered(iris: readonly string[]): Promise<ReadonlySet<string>>;
  /** The stored revisions among IDs, by their lowercase IDs. */
  revisions(ids: readonly Uuid[]): Promise<ReadonlyMap<string, SourceRevision>>;
}

/** The submitted documents and their saved forms, ready to persist. */
export interface PreparedWrite {
  readonly diagnostics: readonly Diagnostic[];
  readonly changes: readonly NormalizationChange[];
  readonly resources: readonly PreparedResource[];
}

export { pathKey } from "./context.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPath(value: unknown): value is FieldPath {
  return (
    Array.isArray(value) &&
    value.every(
      (segment) =>
        typeof segment === "string" ||
        (Number.isSafeInteger(segment) && segment >= 0),
    )
  );
}

/**
 * Checks the shape of a request's declared sources.
 * @returns Why they are malformed, or null.
 */
export function checkSourceShapes(sources: unknown): LocalWriteError | null {
  return sources === undefined ||
    (Array.isArray(sources) &&
      sources.every(
        (source: unknown) =>
          isPlainObject(source) &&
          isPath(source.path) &&
          validateUuid(source.revisionId),
      ))
    ? null
    : writeError(
        "invalid_request",
        "sources must be a list of paths with revision IDs.",
      );
}

/**
 * Checks the request's shape before anything reads its document, since the
 * request may come straight from a client.
 * @returns Why the request is malformed, or null.
 */
export function checkCreateRequest(
  request: CreateRequest,
): LocalWriteError | null {
  const invalid = (message: string) => writeError("invalid_request", message);
  if (!isPlainObject(request) || request.operation !== "create") {
    return invalid("Expected a create request.");
  }
  if (!validateUuid(request.actorId)) return invalid("Invalid actor ID.");
  if (!isPlainObject(request.document)) {
    return invalid("The document must be a JSON object.");
  }
  if (request.publish !== undefined && typeof request.publish !== "boolean") {
    return invalid("publish must be a boolean.");
  }
  if (!Array.isArray(request.resources)) {
    return invalid("resources must be an array.");
  }
  const sourceError = checkSourceShapes(request.sources);
  if (sourceError != null) return sourceError;
  for (const resource of request.resources as unknown[]) {
    if (
      !isPlainObject(resource) ||
      !isPath(resource.path) ||
      (resource.kind !== "object" && resource.kind !== "activity") ||
      (resource.representation !== undefined &&
        resource.representation !== "embedded" &&
        resource.representation !== "reference")
    ) {
      return invalid(
        "Each resource needs a path, a kind of object or activity, and an " +
          "optional representation of embedded or reference.",
      );
    }
  }
  return null;
}

/**
 * The request as a preview token binds it, with defaults spelled out.
 * @returns A JSON value to digest.
 */
export function bindableRequest(request: CreateRequest): unknown {
  return {
    operation: request.operation,
    actorId: request.actorId,
    document: request.document,
    resources: request.resources.map(({ path, kind, representation }) => ({
      path,
      kind,
      representation: representation ?? "embedded",
    })),
    publish: request.publish === true,
    sources: (request.sources ?? []).map(({ path, revisionId }) => ({
      path,
      revisionId,
    })),
  };
}

function parentPath(path: FieldPath): FieldPath {
  return typeof path.at(-1) === "number"
    ? path.slice(0, -2)
    : path.slice(0, -1);
}

function savableAs(kind: NewResource["kind"], node: DocumentNode): boolean {
  return kind === "activity"
    ? node.kind === "activity"
    : node.kind === "object" || node.type === QUESTION_TYPE;
}

function checkPublication(
  request: CreateRequest,
  nodes: ReadonlyMap<string, DocumentNode>,
): LocalWriteError | null {
  if (request.publish !== true) return null;
  const root = nodes.get(pathKey([]));
  const rootKind = request.resources.find(
    ({ path }) => path.length === 0,
  )?.kind;
  return root?.kind === "activity" && rootKind === "activity"
    ? null
    : writeError("invalid_request", "Only an activity can be published.");
}

function checkDescriptors(
  request: CreateRequest,
  nodes: ReadonlyMap<string, DocumentNode>,
): LocalWriteError | null {
  const invalid = (message: string) => writeError("invalid_request", message);
  const paths = new Set<string>();
  for (const { path } of request.resources) {
    if (paths.has(pathKey(path))) {
      return invalid(`The resource ${pathKey(path)} is listed twice.`);
    }
    paths.add(pathKey(path));
  }
  if (!paths.has(pathKey([]))) {
    return invalid("The root document must be one of the new resources.");
  }
  for (const { path, kind, representation } of request.resources) {
    const node = nodes.get(pathKey(path));
    if (node == null) {
      return invalid(`${pathKey(path)} is not an embedded document.`);
    }
    if (!savableAs(kind, node)) {
      return invalid(
        `${pathKey(path)} is not ${kind === "activity" ? "an activity" : "an object"} ` +
          "that can be saved as a local resource.",
      );
    }
    if (path.length === 0) {
      if (representation !== undefined) {
        return invalid("The root document has no representation.");
      }
      continue;
    }
    if (
      node.property == null ||
      !NESTING_PROPERTIES.has(node.property) ||
      !paths.has(pathKey(parentPath(path)))
    ) {
      return invalid(
        `${pathKey(path)} must be embedded in a new resource's object, ` +
          "target, origin, result, or instrument.",
      );
    }
  }
  return checkPublication(request, nodes);
}

/**
 * Allocates fresh server values for a request's new resources.
 * @returns The allocation a preview token will carry.
 */
export function allocate(resources: readonly NewResource[]): Allocation {
  return {
    ids: new Map(resources.map(({ path }) => [pathKey(path), uuidV7()])),
    timestamp: toMicroseconds(Temporal.Now.instant()),
  };
}

// Paths come from submitted documents, whose keys may be spelled
// `__proto__`; only own properties are defined.
function setAt(document: JsonObject, path: FieldPath, value: JsonValue): void {
  const parent = valueAt(document, path.slice(0, -1));
  if (parent === null || typeof parent !== "object") {
    throw new TypeError("The parent of a nested resource is not a document.");
  }
  Object.defineProperty(parent, path.at(-1)!, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function resourceIri(
  federation: Federation<unknown>,
  actor: WritingActor,
  kind: NewResource["kind"],
  type: string,
  id: Uuid,
): string {
  const ctx = federation.createContext(actor.origin, undefined);
  if (kind === "object") {
    return ctx.getObjectUri(APObject, { identifier: actor.id, id }).href;
  }
  return (
    type === CREATE_TYPE
      ? ctx.getObjectUri(Create, { id })
      : ctx.getObjectUri(Activity, { id })
  ).href;
}

const isInstanceIri = (iri: string, rootOrigin: URL): boolean =>
  URL.canParse(iri) && classifyHost(new URL(iri), rootOrigin) === "instance";

// Any absolute IRI off DrFed instance hosts, not a blank node identifier.
const isRemoteIri = (iri: string, rootOrigin: URL): boolean =>
  !iri.startsWith("_:") && URL.canParse(iri) && !isInstanceIri(iri, rootOrigin);

// The document that embeds the document at a path, past list indexes.
function containerPath(path: FieldPath): FieldPath {
  let end = path.length;
  while (end > 0 && typeof path[end - 1] === "number") end -= 1;
  return path.slice(0, Math.max(0, end - 1));
}

function parentPathOf(node: DocumentNode | ExtensionNode): FieldPath {
  return "parent" in node && node.parent != null
    ? node.parent
    : containerPath(node.path);
}

/**
 * Whether a remote `id` names a document that states something about it.  A
 * node object with nothing but an `id` and types is a reference, like an IRI,
 * and a `Link` is no resource; neither copies a resource, so ADR 0006 does
 * not require it to be known.
 * @returns Whether the node's remote `id` must be a registered resource.
 */
function copiesResource(node: DocumentNode | ExtensionNode): boolean {
  if (node.kind === "link") return false;
  if (node.extensionProperties.length > 0) return true;
  return [...node.properties.keys()].some(
    (property) => property !== "id" && property !== "type",
  );
}

function isCopiedRemoteId(
  node: DocumentNode | ExtensionNode,
  property: string,
  iri: string,
  rootOrigin: URL,
): boolean {
  return (
    property === "id" && copiesResource(node) && isRemoteIri(iri, rootOrigin)
  );
}

/**
 * Finds identity claims in documents that are not new resources, and in the
 * node objects of their extension values, which federation reads serve too:
 * `actor` and `attributedTo` values, including the `id` or `href` of a
 * document embedded there and the `href` of a `Link` embedded elsewhere with
 * the `id` one names, and other `id` values.  On a DrFed instance host, an
 * actor claim must be an actor of the acting actor's instance, and an `id`
 * must be registered or allocated in this write.  Elsewhere, following
 * ADR 0006, an actor claim is allowed only in a document whose `id` is a
 * registered resource, and an `id` must be registered.  Values are compared
 * as the context resolves them, so aliases and compact IRIs cannot hide a
 * claim.
 * @returns The denied claims' paths with their reasons, each path once.
 */
export async function deniedClaims(
  nodes: readonly DocumentNode[],
  created: ReadonlyMap<string, NewResource["kind"]>,
  allocated: ReadonlySet<string>,
  rootOrigin: URL,
  lookups: IdentityLookups,
): Promise<DocumentAuthority[]> {
  const actors: { iri: string; path: FieldPath }[] = [];
  const ids: { iri: string; path: FieldPath }[] = [];
  // A remote actor claim is judged by the id of the document making it.
  const remoteActors: {
    iri: string;
    path: FieldPath;
    claimant: string | undefined;
  }[] = [];
  const remoteIds: { iri: string; path: FieldPath }[] = [];
  const described = [
    ...nodes,
    ...nodes.flatMap(({ extensions }) => extensions),
  ];
  const byPath = new Map(described.map((node) => [pathKey(node.path), node]));
  // The id a document stands for, unless this write allocates it.
  const standingId = (node: (typeof described)[number] | undefined) =>
    node == null || created.has(pathKey(node.path))
      ? undefined
      : node.identifiers.find(({ property }) => property === "id")?.iri;
  // An embedded actor's id or href is claimed by the document embedding it.
  const claimantOf = (
    node: (typeof described)[number],
    property: string,
  ): string | undefined =>
    standingId(
      property === "actor" || property === "attributedTo"
        ? node
        : byPath.get(pathKey(parentPathOf(node))),
    );
  // A reference names what a Link the document embeds with its id does.
  const linked = Map.groupBy(
    described.flatMap((node) => {
      const id = node.identifiers.find(({ property }) => property === "id");
      const href = node.identifiers.find(({ property }) => property === "href");
      return node.kind === "link" && id != null && href != null
        ? [{ id: id.iri, iri: href.iri, path: href.path }]
        : [];
    }),
    ({ id }) => id,
  );
  for (const node of described) {
    // A new resource's id and author are server-owned; checking them here
    // would only repeat the conflict preparation reports.  Its other
    // attribution property, such as attributedTo on an activity, is a claim.
    const createdKind = created.get(pathKey(node.path));
    const owned = createdKind === "activity" ? "actor" : "attributedTo";
    const embedsActor =
      node.property === "actor" || node.property === "attributedTo";
    for (const { property, iri, path } of node.identifiers) {
      if (createdKind != null && (property === "id" || property === owned)) {
        continue;
      }
      // An embedded actor claims its id, or a Link the href it names.
      const isActor =
        property === "actor" ||
        property === "attributedTo" ||
        ((property === "id" || property === "href") && embedsActor);
      if (!isActor && property !== "id") continue;
      const claims = [
        { iri, path },
        ...(isActor ? (linked.get(iri) ?? []) : []),
      ];
      (isActor ? actors : ids).push(
        ...claims.filter((claim) => isInstanceIri(claim.iri, rootOrigin)),
      );
      const remote = claims.filter((claim) =>
        isRemoteIri(claim.iri, rootOrigin),
      );
      if (isCopiedRemoteId(node, property, iri, rootOrigin)) {
        remoteIds.push({ iri, path });
      }
      if (!isActor) continue;
      const claimant = claimantOf(node, property);
      remoteActors.push(...remote.map((claim) => ({ ...claim, claimant })));
    }
  }
  const [localActors, registered] = await Promise.all([
    lookups.localActors([...new Set(actors.map(({ iri }) => iri))]),
    lookups.registered([
      ...new Set([
        ...ids.map(({ iri }) => iri),
        ...remoteIds.map(({ iri }) => iri),
        ...remoteActors.flatMap(({ claimant }) =>
          claimant == null ? [] : [claimant],
        ),
      ]),
    ]),
  ]);
  return denyOnce([
    ...[
      ...actors.filter(({ iri }) => !localActors.has(iri)),
      ...ids.filter(({ iri }) => !registered.has(iri) && !allocated.has(iri)),
    ].map(({ path }) => ({
      path,
      reason: "unauthorized_local_identity" as const,
    })),
    ...remoteActors
      .filter(({ claimant }) => claimant == null || !registered.has(claimant))
      .map(({ path }) => ({
        path,
        reason: "unauthorized_remote_identity" as const,
      })),
    ...remoteIds
      .filter(({ iri }) => !registered.has(iri))
      .map(({ path }) => ({
        path,
        reason: "unknown_remote_resource" as const,
      })),
  ]);
}

/**
 * Several claims can reach one path, as a Link's own href and the href its
 * id names; each path is denied once, for the first reason found.
 * @returns One denied authority per path, in the order found.
 */
function denyOnce(
  denied: readonly { path: FieldPath; reason: AuthorityReason }[],
): DocumentAuthority[] {
  const byPath = new Map<string, DocumentAuthority>();
  for (const { path, reason } of denied) {
    const key = pathKey(path);
    if (!byPath.has(key)) byPath.set(key, { allowed: false, path, reason });
  }
  return [...byPath.values()];
}

/**
 * Refuses a document that spells one indexed property in several ways, as
 * in `to` beside an alias of it: their occurrences would share positions,
 * and an index that silently left some out could hide a recipient.
 * @returns The findings at every spelling after the first.
 */
export function checkIndexable(document: JsonObject): Diagnostic[] {
  const root = describeDocument(document)?.find(
    ({ path }) => path.length === 0,
  );
  const diagnostics: Diagnostic[] = [];
  for (const property of [...ADDRESSING_PROPERTIES, ...RELATION_PROPERTIES]) {
    for (const source of root?.properties.get(property)?.slice(1) ?? []) {
      diagnostics.push({
        reason: "unsupported_value_form",
        ...DIAGNOSTIC_REASONS.unsupported_value_form,
        path: [source],
        message: `Several spellings of ${property} cannot be saved yet; use one.`,
      });
    }
  }
  return diagnostics;
}

/**
 * Indexes a saved document's root addressing and relations by meaning, as
 * `interpretDocument()` reads them for every document it embeds as well.
 * Several spellings of one property must have been refused by
 * {@link checkIndexable}, or their positions would collide.
 * @returns Addressing occurrences at their source positions, without
 *          anonymous recipients, and relations.
 */
export function indexDocument(document: JsonObject): {
  addressing: AddressingOccurrence[];
  relations: RevisionRelationInput[];
} {
  const root = interpretDocument(document)?.[0];
  if (root == null) return { addressing: [], relations: [] };
  return {
    addressing: root.addressing.flatMap(({ property, position, iri }) =>
      iri == null ? [] : [{ property, position, iri }],
    ),
    relations: root.relations.map(
      ({ property, path, representation, iri }) => ({
        property,
        path,
        representation,
        targetIri: iri,
      }),
    ),
  };
}

/**
 * Splits a nested new resource out of the prepared document: its own saved
 * document states the context it inherited, and is checked on its own.
 * @returns The embedded value, its standalone document, and the context
 *          change, or why it is not valid on its own.
 */
function extractNested(
  prepared: JsonObject,
  preparedNodes: ReadonlySet<string>,
  working: JsonObject,
  path: FieldPath,
):
  | {
      value: JsonObject;
      standalone: Record<string, JsonValue>;
      changes: NormalizationChange[];
    }
  | LocalWriteError {
  const changes: NormalizationChange[] = [];
  const value = valueAt(working, path) as JsonObject;
  const standalone = structuredClone(value) as Record<string, JsonValue>;
  const chain = effectiveContext(prepared, preparedNodes, path);
  const own = value["@context"];
  if (chain.length > 0) {
    const context = chain.length === 1 ? chain[0]! : chain;
    if (JSON.stringify(context) !== JSON.stringify(own ?? null)) {
      standalone["@context"] = context;
      changes.push(
        own === undefined
          ? {
              operation: "add",
              reason: "materialize_effective_context",
              path: [...path, "@context"],
              after: context,
              message: "The saved resource states the context it inherited.",
            }
          : {
              operation: "replace",
              reason: "materialize_effective_context",
              path: [...path, "@context"],
              before: own,
              after: context,
              message: "The saved resource states the context it inherited.",
            },
      );
    }
  }
  const checked = validateDocument(standalone);
  if (
    !checked.complete ||
    checked.diagnostics.some(({ severity }) => severity === "error")
  ) {
    return writeError(
      "invalid_document",
      "A nested resource is not valid on its own.",
      checked.diagnostics.map((diagnostic) => ({
        ...diagnostic,
        path: [...path, ...diagnostic.path],
      })),
    );
  }
  return { value, standalone, changes };
}

/**
 * Prepares a create request: checks its descriptors, applies the server's
 * values, checks identity claims, and splits out each new resource's saved
 * document.  It writes nothing; a commit runs it again under its locks.
 * @returns The prepared write, or why it cannot be written.
 */
export async function prepareCreate(
  federation: Federation<unknown>,
  rootOrigin: URL,
  actor: WritingActor,
  request: CreateRequest,
  allocation: Allocation,
  lookups: IdentityLookups,
): Promise<PreparedWrite | LocalWriteError> {
  const submitted = request.document;
  const nodes = describeDocument(submitted);
  if (nodes == null) {
    return writeError(
      "invalid_document",
      "The document is not valid.",
      validateDocument(submitted).diagnostics,
    );
  }
  const byPath = new Map(nodes.map((node) => [pathKey(node.path), node]));
  const descriptorError = checkDescriptors(request, byPath);
  if (descriptorError != null) return descriptorError;
  const sourceError = await checkSources(
    request.sources ?? [],
    nodes,
    new Set(request.resources.map(({ path }) => pathKey(path))),
    new Set(),
    lookups.revisions,
  );
  if (sourceError != null) return sourceError;
  const keys = request.resources.map(({ path }) => pathKey(path));
  if (
    allocation.ids.size !== keys.length ||
    keys.some((key) => !allocation.ids.has(key))
  ) {
    return writeError("stale_preview", "The preview no longer matches.");
  }
  const published = allocation.timestamp.toString();
  const planned = request.resources.map((resource) => {
    const id = allocation.ids.get(pathKey(resource.path))!;
    const node = byPath.get(pathKey(resource.path))!;
    return {
      ...resource,
      id,
      iri: resourceIri(federation, actor, resource.kind, node.type, id),
    };
  });
  const serverOwnedFields: ServerOwnedField[] = planned.flatMap(
    ({ path, kind, iri }) => [
      { path: [...path, "id"], value: iri },
      {
        path: [...path, kind === "activity" ? "actor" : "attributedTo"],
        value: actor.iri,
      },
      { path: [...path, "published"], value: published },
    ],
  );
  const denied = await deniedClaims(
    nodes,
    new Map(planned.map(({ path, kind }) => [pathKey(path), kind])),
    new Set(planned.map(({ iri }) => iri)),
    rootOrigin,
    lookups,
  );
  const result = prepareDocument(submitted, {
    authority: [{ allowed: true, path: [] }, ...denied],
    serverOwnedFields,
  });
  if (
    !result.complete ||
    result.diagnostics.some(({ severity }) => severity === "error")
  ) {
    return writeError(
      "invalid_document",
      "The document cannot be saved as submitted.",
      result.diagnostics,
    );
  }
  const prepared = structuredClone(
    result.normalizedDocument ?? submitted,
  ) as JsonObject;
  const unindexable = checkIndexable(prepared);
  if (unindexable.length > 0) {
    return writeError(
      "invalid_document",
      "The document cannot be saved as submitted.",
      unindexable,
    );
  }
  const preparedNodes = new Set(
    (describeDocument(prepared) ?? []).map(({ path }) => pathKey(path)),
  );
  const working = structuredClone(prepared) as Record<string, JsonValue>;
  const changes: NormalizationChange[] = [...result.changes];
  const diagnostics: Diagnostic[] = [...result.diagnostics];
  const resources: PreparedResource[] = [];
  // Deepest first, so that a parent embeds or refers to its saved children.
  for (const resource of planned.toSorted(
    (left, right) => right.path.length - left.path.length,
  )) {
    const { path, kind, id, iri, representation } = resource;
    let document: JsonObject;
    if (path.length === 0) {
      document = working;
    } else {
      const extracted = extractNested(prepared, preparedNodes, working, path);
      if ("type" in extracted) return extracted;
      changes.push(...extracted.changes);
      const { value, standalone } = extracted;
      const nestedUnindexable = checkIndexable(standalone);
      if (nestedUnindexable.length > 0) {
        return writeError(
          "invalid_document",
          "A nested resource cannot be saved as submitted.",
          nestedUnindexable.map((diagnostic) => ({
            ...diagnostic,
            path: [...path, ...diagnostic.path],
          })),
        );
      }
      document = standalone;
      if (representation === "reference") {
        setAt(working, path, iri);
        changes.push({
          operation: "replace",
          reason: "reference_created_resource",
          path,
          before: value,
          after: iri,
          message: "The parent refers to the new resource by its IRI.",
        });
      }
    }
    resources.push({
      path,
      kind,
      id,
      iri,
      generated: false,
      document,
      ...indexDocument(document),
    });
  }
  return { diagnostics, changes, resources };
}
