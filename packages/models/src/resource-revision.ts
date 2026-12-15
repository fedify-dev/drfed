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

import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";

import type { Database, Transaction } from "./db.ts";
import { expandDocument } from "./expansion.ts";
import { json } from "./json-text.ts";
import { LegacyResourceRevisionError } from "./legacy-resource-revision-error.ts";
import { ResourceRevisionStateError } from "./resource-revision-state-error.ts";
import {
  type AddressingInput,
  type AddressingOccurrence,
  ResourceKindConflictError,
  checkAddressingOccurrences,
  replaceAddressing,
} from "./resource.ts";
import { RevisionConflictError } from "./revision-conflict-error.ts";
import {
  type RevisionExpansionInput,
  type SerializedExpansion,
  checkExpansionSource,
  checkRevisionExpansion,
  expansionRow,
  serializeExpansion,
} from "./revision-expansion.ts";
import {
  type NewActivityPubObject,
  type ResourceRevision,
  type RevisionAddressing,
  type RevisionEmbedding,
  type RevisionExpansion,
  type RevisionRelation,
  activities,
  addressingPropertyEnum,
  addressing as addressingTable,
  objects,
  resourceHeads,
  resourceRevisionCaptureEnum,
  resourceRevisionProjectionEnum,
  resourceRevisions,
  resources,
  revisionAddressing,
  revisionEmbeddingRelationEnum,
  revisionEmbeddings,
  revisionExpansions,
  revisionRelations,
} from "./schema.ts";
import { storableText } from "./text.ts";
import { type Uuid, areUuidsEqual, uuidV7, validateUuid } from "./uuid.ts";

/** A value representable by JSON, without implicit coercion. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | {
      readonly [property: string]: JsonValue;
    };
export type JsonObject = { readonly [property: string]: JsonValue };

/** A semantic adapter's relation projection; no JSON-LD interpretation occurs here. */
export interface RevisionRelationInput {
  readonly property: string;
  readonly path?: readonly (string | number)[] | null;
  readonly representation: RevisionRelation["representation"];
  readonly targetIri?: string | null;
}

/**
 * Where an embedded document of a new snapshot came from, as
 * `revisionEmbeddings` records it.  The caller decides the relation by
 * comparing the documents; nothing is compared here.
 */
export interface RevisionEmbeddingInput {
  /** The embedded document's source path from the root; never `[]`. */
  readonly path: readonly (string | number)[];
  /** A snapshot of another resource, stored before this revision. */
  readonly sourceRevisionId: Uuid;
  readonly relation: RevisionEmbedding["relation"];
}

interface AppendBase {
  readonly resourceId: Uuid;
  readonly resourceKind: "object" | "activity";
  /** Null requires that the resource has no current revision. */
  readonly expectedRevisionId: Uuid | null;
}
export type AppendResourceRevisionInput = AppendBase &
  (
    | {
        readonly kind: "snapshot";
        readonly document: JsonObject;
        readonly capture: ResourceRevision["capture"];
        readonly addressing?: AddressingInput;
        /**
         * Explicit occurrences at their source positions, instead of
         * `addressing`; positions of unindexed values stay unused.
         */
        readonly addressingOccurrences?: readonly AddressingOccurrence[];
        readonly relations?: readonly RevisionRelationInput[];
        /** Embedded documents whose source is known, each path once. */
        readonly embeddings?: readonly RevisionEmbeddingInput[];
        readonly projection?: ResourceRevision["projection"];
        /**
         * The document's expansion.  When omitted, the document is expanded
         * offline, from preloaded contexts only, before this function opens
         * its transaction, or within the caller's.  A document that needs
         * remote contexts must be expanded before the caller's transaction
         * and passed here, since none is fetched within it.
         */
        readonly expansion?: RevisionExpansionInput;
      }
    | {
        readonly kind: "whiteout";
        readonly deleted: Temporal.Instant;
        readonly formerTypes: readonly string[];
      }
  );

export {
  type RevisionExpansionInput,
  type UnexpandedRevision,
  findCarryingActivityRevision,
  listFailedRevisions,
  listUnexpandedRevisions,
  recordRevisionExpansion,
  retryRevisionExpansion,
} from "./revision-expansion.ts";

/** Protected local JSON and projections, not an authorized or wire representation. */
export interface StoredResourceRevision extends ResourceRevision {
  readonly addressing: readonly RevisionAddressing[];
  readonly relations: readonly RevisionRelation[];
}

export { RevisionConflictError } from "./revision-conflict-error.ts";
export { LegacyResourceRevisionError } from "./legacy-resource-revision-error.ts";
export { ResourceRevisionStateError } from "./resource-revision-state-error.ts";

function text(value: unknown): asserts value is string {
  if (typeof value !== "string" || !storableText(value)) {
    throw new TypeError("A projection must contain losslessly storable text.");
  }
}

function projectionRows(
  input: AddressingInput = {},
): Omit<RevisionAddressing, "revisionId">[] {
  const rows: Omit<RevisionAddressing, "revisionId">[] = [];
  for (const property of Object.keys(input)) {
    if (
      !addressingPropertyEnum.enumValues.includes(
        property as RevisionAddressing["property"],
      )
    ) {
      throw new TypeError("Unknown addressing projection property.");
    }
  }
  for (const property of addressingPropertyEnum.enumValues) {
    const values = input[property];
    if (values === undefined) continue;
    if (!Array.isArray(values)) {
      throw new TypeError("Addressing projections must be arrays.");
    }
    for (const [position, iri] of values.entries()) {
      text(iri);
      rows.push({ property, position, iri });
    }
  }
  return rows;
}

function relationRows(
  input: readonly RevisionRelationInput[] = [],
): Omit<RevisionRelation, "revisionId">[] {
  if (!Array.isArray(input)) {
    throw new TypeError("Relation projections must be arrays.");
  }
  return input.map((relation, occurrence) => {
    text(relation.property);
    const targetIri = relation.targetIri ?? null;
    if (targetIri !== null) text(targetIri);
    if (
      !["reference", "embedded", "link"].includes(relation.representation) ||
      (relation.representation === "reference" && targetIri === null)
    ) {
      throw new TypeError("Invalid relation representation.");
    }
    const path = relation.path ?? null;
    if (
      path !== null &&
      (!Array.isArray(path) ||
        Array.from(path).some(
          (part) =>
            typeof part !== "string" &&
            !(Number.isSafeInteger(part) && part >= 0),
        ))
    ) {
      throw new TypeError(
        "A relation path must contain field names and nonnegative indexes.",
      );
    }
    return {
      occurrence,
      property: relation.property,
      representation: relation.representation,
      targetIri,
      path: path === null ? null : [...path],
    };
  });
}

function embeddingRows(
  input: readonly RevisionEmbeddingInput[] = [],
): Omit<RevisionEmbedding, "revisionId">[] {
  if (!Array.isArray(input)) {
    throw new TypeError("Embedding projections must be arrays.");
  }
  const paths = new Set<string>();
  return input.map(({ path, sourceRevisionId, relation }) => {
    if (
      !Array.isArray(path) ||
      path.length < 1 ||
      Array.from(path).some(
        (part) =>
          typeof part !== "string" &&
          !(Number.isSafeInteger(part) && part >= 0),
      )
    ) {
      throw new TypeError(
        "An embedding path must name a nonempty list of field names and " +
          "nonnegative indexes.",
      );
    }
    for (const part of path) if (typeof part === "string") text(part);
    const key = JSON.stringify(path);
    if (paths.has(key)) {
      throw new TypeError("Each embedding path must be given once.");
    }
    paths.add(key);
    if (!validateUuid(sourceRevisionId)) {
      throw new TypeError("Expected a source revision UUID.");
    }
    if (!revisionEmbeddingRelationEnum.enumValues.includes(relation)) {
      throw new TypeError("Invalid embedding relation.");
    }
    return { path: [...path], sourceRevisionId, relation };
  });
}

async function current(
  db: Database | Transaction,
  resourceId: Uuid,
): Promise<ResourceRevision | null> {
  const [row] = await db
    .select({ revision: resourceRevisions })
    .from(resourceHeads)
    .innerJoin(
      resourceRevisions,
      and(
        eq(resourceHeads.resourceId, resourceRevisions.resourceId),
        eq(resourceHeads.revisionId, resourceRevisions.id),
      ),
    )
    .where(eq(resourceHeads.resourceId, resourceId))
    .limit(1);
  return row?.revision ?? null;
}

async function hydrate(
  db: Database | Transaction,
  revision: ResourceRevision,
): Promise<StoredResourceRevision> {
  const [addressing, relations] = await Promise.all([
    db
      .select()
      .from(revisionAddressing)
      .where(eq(revisionAddressing.revisionId, revision.id))
      .orderBy(revisionAddressing.property, revisionAddressing.position),
    db
      .select()
      .from(revisionRelations)
      .where(eq(revisionRelations.revisionId, revision.id))
      .orderBy(revisionRelations.occurrence),
  ]);
  return { ...revision, addressing, relations };
}

interface PreparedRevision extends AppendBase {
  readonly kind: "snapshot" | "whiteout";
  readonly serialized: string | null;
  readonly capture: ResourceRevision["capture"] | undefined;
  readonly projection: ResourceRevision["projection"] | undefined;
  readonly addressing: Omit<RevisionAddressing, "revisionId">[];
  readonly relations: Omit<RevisionRelation, "revisionId">[];
  readonly embeddings: Omit<RevisionEmbedding, "revisionId">[];
  readonly deleted: Temporal.Instant | null;
  readonly formerTypes: string[] | null;
  /**
   * Serialized when the revision is prepared, so that a caller changing its
   * expansion afterwards cannot change what is stored; undefined until the
   * snapshot is expanded.
   */
  readonly expansion: SerializedExpansion | undefined;
  /** The snapshot document, kept to expand it before the transaction. */
  readonly source: JsonObject | null;
}

type PreparedValue = Omit<PreparedRevision, keyof AppendBase>;
function prepareSnapshot(
  input: Extract<AppendResourceRevisionInput, { kind: "snapshot" }>,
): PreparedValue {
  if (
    input.document === null ||
    typeof input.document !== "object" ||
    Array.isArray(input.document)
  ) {
    throw new TypeError("A new resource document must be a JSON object.");
  }
  const projection = input.projection ?? "partial";
  if (
    !resourceRevisionCaptureEnum.enumValues.includes(input.capture) ||
    !resourceRevisionProjectionEnum.enumValues.includes(projection)
  ) {
    throw new TypeError("Invalid capture or projection category.");
  }
  let addressing: Omit<RevisionAddressing, "revisionId">[];
  if (input.addressingOccurrences === undefined) {
    addressing = projectionRows(input.addressing);
  } else {
    if (input.addressing !== undefined) {
      throw new TypeError("Pass addressing or its occurrences, not both.");
    }
    checkAddressingOccurrences(input.addressingOccurrences);
    addressing = input.addressingOccurrences.map(
      ({ property, position, iri }) => {
        text(iri);
        return { property, position, iri };
      },
    );
  }
  if (input.expansion !== undefined) {
    checkRevisionExpansion(input.expansion);
    checkExpansionSource(input.capture, input.expansion);
  }
  return {
    kind: "snapshot",
    serialized: json(input.document),
    capture: input.capture,
    projection,
    addressing,
    relations: relationRows(input.relations),
    embeddings: embeddingRows(input.embeddings),
    deleted: null,
    formerTypes: null,
    expansion:
      input.expansion === undefined
        ? undefined
        : serializeExpansion(input.expansion),
    source: input.document,
  };
}

function prepareWhiteout(
  input: Extract<AppendResourceRevisionInput, { kind: "whiteout" }>,
): PreparedValue {
  if (
    !(input.deleted instanceof Temporal.Instant) ||
    !Array.isArray(input.formerTypes)
  ) {
    throw new TypeError("Expected a deletion instant and former type array.");
  }
  const formerTypes = [...input.formerTypes];
  for (const type of formerTypes) text(type);
  return {
    kind: "whiteout",
    serialized: null,
    capture: undefined,
    projection: undefined,
    addressing: [],
    relations: [],
    embeddings: [],
    deleted: input.deleted,
    formerTypes,
    expansion: serializeExpansion(null),
    source: null,
  };
}

function prepareRevision(input: AppendResourceRevisionInput): PreparedRevision {
  const { resourceId, resourceKind, expectedRevisionId } = input;
  if (
    !validateUuid(resourceId) ||
    (expectedRevisionId !== null && !validateUuid(expectedRevisionId))
  ) {
    throw new TypeError("Expected canonical resource and revision UUIDs.");
  }
  if (resourceKind !== "object" && resourceKind !== "activity") {
    throw new TypeError("Unsupported resource kind.");
  }
  if (input.kind === "snapshot") {
    return {
      resourceId,
      resourceKind,
      expectedRevisionId,
      ...prepareSnapshot(input),
    };
  }
  if (input.kind === "whiteout") {
    return {
      resourceId,
      resourceKind,
      expectedRevisionId,
      ...prepareWhiteout(input),
    };
  }
  throw new TypeError("Unsupported revision kind.");
}

async function lockRevisionTarget(
  tx: Transaction,
  input: PreparedRevision,
  typed = false,
): Promise<ResourceRevision | null> {
  const { resourceId, resourceKind, expectedRevisionId, kind } = input;
  const [resource] = await tx
    .select()
    .from(resources)
    .where(eq(resources.id, resourceId))
    .for("no key update");
  if (resource === undefined) {
    throw new Error("The canonical resource is not registered.");
  }
  // Read the head separately after the resource lock, including after a wait.
  const previous = await current(tx, resourceId);
  const matches =
    previous === null
      ? expectedRevisionId === null
      : expectedRevisionId !== null &&
        areUuidsEqual(previous.id, expectedRevisionId);
  if (!matches) {
    throw new RevisionConflictError(
      resourceId,
      expectedRevisionId,
      previous?.id ?? null,
    );
  }
  const [legacyObject, legacyActivity] = await Promise.all([
    tx
      .select({ id: objects.id })
      .from(objects)
      .where(eq(objects.id, resourceId))
      .limit(1),
    tx
      .select({ id: activities.id })
      .from(activities)
      .where(eq(activities.id, resourceId))
      .limit(1),
  ]);
  // A typed append has verified and changes the typed row itself.
  if (!typed && (legacyObject.length > 0 || legacyActivity.length > 0)) {
    throw new LegacyResourceRevisionError(resourceId);
  }
  if (resource.kind !== "unknown" && resource.kind !== resourceKind) {
    throw new ResourceKindConflictError(
      resource.iri,
      resource.kind,
      resourceKind,
    );
  }
  if (previous !== null && resourceKind === "activity") {
    throw new ResourceRevisionStateError("activity-immutable");
  }
  if (previous?.kind === "whiteout") {
    throw new ResourceRevisionStateError("deleted");
  }
  if (kind === "whiteout" && previous === null) {
    throw new ResourceRevisionStateError("initial-whiteout");
  }
  if (resource.kind === "unknown") {
    await tx
      .update(resources)
      .set({ kind: resourceKind })
      .where(eq(resources.id, resourceId));
  }
  return previous;
}

async function appendPrepared(
  tx: Transaction,
  input: PreparedRevision,
  typed = false,
): Promise<StoredResourceRevision> {
  const previous = await lockRevisionTarget(tx, input, typed);
  const {
    resourceId,
    kind,
    serialized,
    capture,
    projection,
    deleted,
    formerTypes,
    addressing,
    relations,
    embeddings,
  } = input;
  const id = uuidV7();
  const [revision] = await tx
    .insert(resourceRevisions)
    .values({
      id,
      resourceId,
      sequence: (previous?.sequence ?? 0) + 1,
      kind,
      capture: capture ?? previous!.capture,
      projection: projection ?? previous!.projection,
      // Bound as text, which postgres.js would otherwise serialize again.
      document: serialized === null ? null : sql`${serialized}::text::json`,
      deleted,
      formerTypes,
    })
    .returning();
  if (revision === undefined) {
    throw new Error("Revision insertion returned no row.");
  }
  if (kind === "whiteout") {
    const inherited = await hydrate(tx, previous!);
    addressing.push(
      ...inherited.addressing.map(({ revisionId: _revisionId, ...row }) => row),
    );
    relations.push(
      ...inherited.relations.map(({ revisionId: _revisionId, ...row }) => row),
    );
  }
  if (addressing.length > 0) {
    await tx
      .insert(revisionAddressing)
      .values(addressing.map((row) => ({ ...row, revisionId: id })));
  }
  if (relations.length > 0) {
    await tx
      .insert(revisionRelations)
      .values(relations.map((row) => ({ ...row, revisionId: id })));
  }
  if (embeddings.length > 0) {
    await tx
      .insert(revisionEmbeddings)
      .values(embeddings.map((row) => ({ ...row, revisionId: id })));
  }
  if (input.expansion === undefined) {
    throw new TypeError("A snapshot must be expanded before its transaction.");
  }
  await tx.insert(revisionExpansions).values(expansionRow(id, input.expansion));
  if (previous === null) {
    await tx.insert(resourceHeads).values({ resourceId, revisionId: id });
  } else {
    await tx
      .update(resourceHeads)
      .set({ revisionId: id })
      .where(eq(resourceHeads.resourceId, resourceId));
  }
  return await hydrate(tx, revision);
}

// Expand outside the transaction the caller is about to open.
async function expanded(prepared: PreparedRevision): Promise<PreparedRevision> {
  if (prepared.expansion !== undefined || prepared.source === null) {
    return prepared;
  }
  // Without the context it inherits, an embedded document would expand to
  // something else; it is expanded from the activity that carried it.
  if (prepared.capture === "embedded") {
    throw new TypeError("An embedded snapshot needs its given expansion.");
  }
  const expansion = await expandDocument(prepared.source);
  if (expansion.outcome === "no_document") {
    throw new TypeError("A snapshot revision has a document.");
  }
  return { ...prepared, expansion: serializeExpansion(expansion) };
}

/**
 * Appends one current object version or saved activity, atomically with projections.
 * The caller must validate the document and authorize the write. Lock multiple
 * canonical IRIs in sorted order before composing several appends in one transaction.
 * This does not publish, change collection membership, or reserve delivery.
 * The revision's expansion is stored with it; see the `expansion` input.
 * @returns The stored revision, including protected blind addressing.
 */
export async function appendResourceRevision(
  db: Database | Transaction,
  input: AppendResourceRevisionInput,
): Promise<StoredResourceRevision> {
  const prepared = await expanded(prepareRevision(input));
  return await db.transaction((tx) => appendPrepared(tx, prepared));
}

/**
 * Loads the recorded expansion of a revision's document.
 * @returns The expansion, or null if the revision has not been expanded.
 */
export async function loadRevisionExpansion(
  db: Database | Transaction,
  revisionId: Uuid,
): Promise<RevisionExpansion | null> {
  const [row] = await db
    .select()
    .from(revisionExpansions)
    .where(eq(revisionExpansions.revisionId, revisionId))
    .limit(1);
  return row ?? null;
}

/**
 * Loads protected local JSON without applying authorization or stripping bto/bcc.
 * @returns The immutable revision and projections, or null if not found.
 */
export async function loadResourceRevision(
  db: Database | Transaction,
  revisionId: Uuid,
): Promise<StoredResourceRevision | null> {
  const [revision] = await db
    .select()
    .from(resourceRevisions)
    .where(eq(resourceRevisions.id, revisionId))
    .limit(1);
  return revision === undefined ? null : await hydrate(db, revision);
}

/**
 * Loads current protected local state without dereferencing any document target.
 * @returns A snapshot, unavailable record or whiteout, or null when unversioned.
 */
export async function loadCurrentResourceRevision(
  db: Database | Transaction,
  resourceId: Uuid,
): Promise<StoredResourceRevision | null> {
  const revision = await current(db, resourceId);
  return revision === null ? null : await hydrate(db, revision);
}

const MAX_HISTORY_LIMIT = 100;
const DEFAULT_HISTORY_LIMIT = 20;
/**
 * Lists protected history in descending sequence order; authorization belongs to callers.
 * @returns Up to limit revisions strictly before beforeSequence, when supplied.
 */
export async function listResourceRevisions(
  db: Database | Transaction,
  resourceId: Uuid,
  options: { readonly beforeSequence?: number; readonly limit?: number } = {},
): Promise<StoredResourceRevision[]> {
  const { beforeSequence, limit = DEFAULT_HISTORY_LIMIT } = options;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_HISTORY_LIMIT ||
    (beforeSequence !== undefined &&
      (!Number.isSafeInteger(beforeSequence) || beforeSequence < 1))
  ) {
    throw new RangeError("Invalid history bounds.");
  }
  const revisions = await db
    .select()
    .from(resourceRevisions)
    .where(
      and(
        eq(resourceRevisions.resourceId, resourceId),
        beforeSequence === undefined
          ? undefined
          : lt(resourceRevisions.sequence, beforeSequence),
      ),
    )
    .orderBy(desc(resourceRevisions.sequence))
    .limit(limit);
  if (revisions.length === 0) return [];
  const revisionIds = revisions.map(({ id }) => id);
  const [addressing, relations] = await Promise.all([
    db
      .select()
      .from(revisionAddressing)
      .where(inArray(revisionAddressing.revisionId, revisionIds))
      .orderBy(revisionAddressing.property, revisionAddressing.position),
    db
      .select()
      .from(revisionRelations)
      .where(inArray(revisionRelations.revisionId, revisionIds))
      .orderBy(revisionRelations.occurrence),
  ]);
  const addressingByRevision = new Map<Uuid, RevisionAddressing[]>();
  for (const row of addressing) {
    const rows = addressingByRevision.get(row.revisionId) ?? [];
    rows.push(row);
    addressingByRevision.set(row.revisionId, rows);
  }
  const relationsByRevision = new Map<Uuid, RevisionRelation[]>();
  for (const row of relations) {
    const rows = relationsByRevision.get(row.revisionId) ?? [];
    rows.push(row);
    relationsByRevision.set(row.revisionId, rows);
  }
  return revisions.map((revision) => ({
    ...revision,
    addressing: addressingByRevision.get(revision.id) ?? [],
    relations: relationsByRevision.get(revision.id) ?? [],
  }));
}

/** Typed object columns a coordinated edit may set, besides its document. */
export type TypedObjectColumns = Pick<
  NewActivityPubObject,
  | "type"
  | "url"
  | "name"
  | "summary"
  | "contentHtml"
  | "language"
  | "sensitive"
  | "published"
  | "updated"
>;

interface TypedRevisionBase {
  readonly resourceId: Uuid;
  /** The current revision; a typed object always has one. */
  readonly expectedRevisionId: Uuid;
}
export type TypedResourceRevisionInput = TypedRevisionBase &
  (
    | {
        readonly kind: "snapshot";
        readonly document: JsonObject;
        /** Every column the typed row serves; `updated` is not implied. */
        readonly columns: Required<Omit<TypedObjectColumns, "type">> &
          Partial<Pick<TypedObjectColumns, "type">>;
        readonly addressingOccurrences: readonly AddressingOccurrence[];
        readonly relations?: readonly RevisionRelationInput[];
        /** Embedded documents whose source is known, each path once. */
        readonly embeddings?: readonly RevisionEmbeddingInput[];
        readonly projection?: ResourceRevision["projection"];
        /** As for {@link appendResourceRevision}. */
        readonly expansion?: RevisionExpansionInput;
      }
    | {
        readonly kind: "whiteout";
        readonly deleted: Temporal.Instant;
        readonly formerTypes: readonly string[];
      }
  );

async function sameTypedState(
  tx: Transaction,
  resourceId: Uuid,
  head: ResourceRevision,
): Promise<boolean> {
  // Compare JSON text, as legacy capture does, rather than parsed values.
  const [row] = await tx
    .select({
      same: sql<boolean>`${objects.document}::text IS NOT DISTINCT FROM ${resourceRevisions.document}::text
        AND NOT EXISTS (
          (SELECT saved.property, saved.position, saved.iri
            FROM ${revisionAddressing} AS saved
            WHERE saved.revision_id = ${head.id})
          EXCEPT ALL
          (SELECT declared.property, declared.position, target.iri
            FROM ${addressingTable} AS declared
            JOIN ${resources} AS target ON target.id = declared.target_id
            WHERE declared.source_id = ${resourceId})
        )
        AND NOT EXISTS (
          (SELECT declared.property, declared.position, target.iri
            FROM ${addressingTable} AS declared
            JOIN ${resources} AS target ON target.id = declared.target_id
            WHERE declared.source_id = ${resourceId})
          EXCEPT ALL
          (SELECT saved.property, saved.position, saved.iri
            FROM ${revisionAddressing} AS saved
            WHERE saved.revision_id = ${head.id})
        )`,
    })
    .from(objects)
    .innerJoin(resourceRevisions, eq(resourceRevisions.id, head.id))
    .where(and(eq(objects.id, resourceId), isNull(objects.deleted)));
  return row?.same === true;
}

/**
 * Edits or deletes an object that has a legacy typed row, keeping the typed
 * row, its current addressing, and the revision history in step.  Under the
 * canonical lock, the current revision must be the expected snapshot, and the
 * typed row's document and addressing must still equal it; otherwise nothing
 * changes.  A snapshot sets the typed columns, the typed document to the same
 * JSON as the new revision, and the current addressing to the occurrences.  A
 * whiteout soft-deletes the typed row and keeps its addressing, which
 * continues to describe the last content.  The caller must validate and
 * authorize the change and check any served column against the old head.
 * The whole write runs in a savepoint, so a caught error leaves no part of it.
 * @returns The appended revision, including protected blind addressing.
 * @throws {RevisionConflictError} If the current revision is not the expected.
 * @throws {LegacyResourceRevisionError} If the resource has no live typed
 *         object or the typed state differs from its current revision.
 * @throws {ResourceRevisionStateError} If the object is already deleted.
 */
export async function writeTypedResourceRevision(
  db: Database | Transaction,
  input: TypedResourceRevisionInput,
): Promise<StoredResourceRevision> {
  const prepared = await expanded(
    prepareRevision(
      input.kind === "snapshot"
        ? {
            resourceId: input.resourceId,
            resourceKind: "object",
            expectedRevisionId: input.expectedRevisionId,
            kind: "snapshot",
            document: input.document,
            capture: "local",
            addressingOccurrences: input.addressingOccurrences,
            ...(input.relations === undefined
              ? {}
              : { relations: input.relations }),
            ...(input.embeddings === undefined
              ? {}
              : { embeddings: input.embeddings }),
            ...(input.projection === undefined
              ? {}
              : { projection: input.projection }),
            ...(input.expansion === undefined
              ? {}
              : { expansion: input.expansion }),
          }
        : {
            resourceId: input.resourceId,
            resourceKind: "object",
            expectedRevisionId: input.expectedRevisionId,
            kind: "whiteout",
            deleted: input.deleted,
            formerTypes: input.formerTypes,
          },
    ),
  );
  if (prepared.expectedRevisionId === null) {
    throw new TypeError("A typed object always has a current revision.");
  }
  return await db.transaction(async (tx) => {
    const [resource] = await tx
      .select({ kind: resources.kind })
      .from(resources)
      .where(eq(resources.id, prepared.resourceId))
      .for("no key update");
    const [typed] = await tx
      .select({ id: objects.id })
      .from(objects)
      .where(eq(objects.id, prepared.resourceId))
      .for("update");
    if (resource?.kind !== "object" || typed === undefined) {
      throw new LegacyResourceRevisionError(prepared.resourceId);
    }
    const head = await current(tx, prepared.resourceId);
    if (
      head === null ||
      !areUuidsEqual(head.id, prepared.expectedRevisionId!)
    ) {
      throw new RevisionConflictError(
        prepared.resourceId,
        prepared.expectedRevisionId,
        head?.id ?? null,
      );
    }
    if (head.kind === "whiteout") {
      throw new ResourceRevisionStateError("deleted");
    }
    if (
      head.kind !== "snapshot" ||
      !(await sameTypedState(tx, prepared.resourceId, head))
    ) {
      throw new LegacyResourceRevisionError(prepared.resourceId);
    }
    if (input.kind === "snapshot") {
      await tx
        .update(objects)
        .set({
          ...input.columns,
          // The edited document is local, not a copy fetched from its IRI.
          fetched: false,
          // Bound as text, which postgres.js would otherwise serialize again.
          document: sql`${prepared.serialized}::text::json`,
        })
        .where(eq(objects.id, prepared.resourceId));
      await replaceAddressing(
        tx,
        prepared.resourceId,
        input.addressingOccurrences,
      );
    } else {
      // Keep the update hook from moving `updated` past the deletion.
      const [row] = await tx
        .select({ updated: objects.updated })
        .from(objects)
        .where(eq(objects.id, prepared.resourceId));
      await tx
        .update(objects)
        .set({ deleted: input.deleted, updated: row!.updated })
        .where(eq(objects.id, prepared.resourceId));
    }
    return await appendPrepared(tx, prepared, true);
  });
}

export {
  type CaptureLegacyResourceRevisionOptions,
  captureLegacyResourceRevision,
} from "./legacy-resource-revision.ts";
