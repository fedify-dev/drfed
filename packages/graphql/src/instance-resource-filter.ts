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
  activityDeliveries,
  collections,
  resourceHeads,
  resourceRevisions,
  resources,
  revisionExpansions,
  revisionReceipts,
} from "@drfed/models/schema";
import { compileExpression } from "@drfed/models/search-query-compiler";
import type { Uuid } from "@drfed/models/uuid";
import { AbsoluteIri, checkExpression } from "@drfed/search-query";
import { PothosValidationError } from "@pothos/core";
import { type SQL, type SQLWrapper, and, not, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import builder from "./builder.ts";
import {
  type Viewer,
  locallyOriginatedResource,
  readableRevision,
} from "./readable.ts";

const as = "https://www.w3.org/ns/activitystreams#";
const publishedProperty = `${as}published`;
const published = AbsoluteIri.parse(publishedProperty)!;
const ownerResource = alias(resources, "collection_owner_resource");

const TimeRange = builder.inputType("InstanceResourceTimeRange", {
  description: "A half-open time range. Either bound may be omitted.",
  fields: (t) => ({
    from: t.field({ type: "DateTime", description: "Inclusive lower bound." }),
    before: t.field({
      type: "DateTime",
      description: "Exclusive upper bound.",
    }),
  }),
});

const Origin = builder.enumType("InstanceResourceOrigin", {
  values: {
    LOCAL: {
      description:
        "DrFed recorded local ownership or a local save, on any hosted instance.",
    },
    REMOTE: {
      description:
        "DrFed has no local ownership or local save for this resource.",
    },
  },
});

export const InstanceResourceFilter = builder.inputType(
  "InstanceResourceFilter",
  {
    fields: (t) => ({
      typeIri: t.field({
        type: "IRI",
        description:
          "An exact root type in the readable current expansion, or the type of a collection without a revision.",
      }),
      actorIri: t.field({
        type: "IRI",
        description:
          "The exact actor of an activity, attributed actor of an object, or recorded owner of a collection.",
      }),
      origin: t.field({ type: Origin }),
      published: t.field({
        type: TimeRange,
        description:
          "The published timestamp in the readable current expansion. Missing publication time is not inferred from storage or delivery.",
      }),
      registered: t.field({
        type: TimeRange,
        description:
          "When DrFed registered the resource IRI, not when it was published.",
      }),
      observed: t.field({
        type: TimeRange,
        description:
          "When an inbound delivery preserved a readable revision in this instance. Local saves without receipts do not match.",
      }),
    }),
  },
);

export type ResourceFilter = typeof InstanceResourceFilter.$inferInput;
type TimeBounds = typeof TimeRange.$inferInput;

function active(range: TimeBounds | null | undefined): range is TimeBounds {
  return range?.from != null || range?.before != null;
}

function timePredicate(column: SQLWrapper, range: TimeBounds): SQL | undefined {
  // Compare against epoch nanoseconds without rounding sub-microsecond bounds.
  const nanos = sql`extract(epoch from ${column}) * 1000000000`;
  return and(
    range.from == null
      ? undefined
      : sql`${nanos} >= ${range.from.epochNanoseconds.toString()}::numeric`,
    range.before == null
      ? undefined
      : sql`${nanos} < ${range.before.epochNanoseconds.toString()}::numeric`,
  );
}

function publishedPredicate(
  range: TimeBounds,
  document: SQLWrapper,
): SQL | undefined {
  // Isolate each value so the two bounds cannot match different timestamps.
  const singleValue = sql`jsonb_build_array(jsonb_build_object(
    ${publishedProperty}::text, jsonb_build_array(publication.value)
  ))`;
  const bound = (
    operator: "ge" | "lt",
    instant: Temporal.Instant | null | undefined,
  ) => {
    if (instant == null) return undefined;
    const checked = checkExpression({
      kind: "comparison",
      operator,
      path: [published],
      value: { kind: "time", value: instant },
    });
    if (!checked.ok) throw new PothosValidationError(checked.error);
    return compileExpression(checked.expression, singleValue);
  };
  return sql`exists (
    select 1 from jsonb_array_elements(
      case when jsonb_typeof(${document} -> ${publishedProperty}::text) = 'array'
        then ${document} -> ${publishedProperty}::text else '[]'::jsonb end
    ) as publication(value)
    where ${and(bound("ge", range.from), bound("lt", range.before))}
  )`;
}

function metadataPredicate(
  viewer: Viewer,
  kind: "activity" | "object" | "collection",
  filter: ResourceFilter,
): SQL | undefined {
  const type = filter.typeIri?.value;
  const actor = filter.actorIri?.value;
  const publication = active(filter.published) ? filter.published : undefined;
  const hasPublication = publication !== undefined;
  if (type == null && actor == null && !hasPublication) return undefined;

  const collectionOwner =
    kind !== "collection" || actor == null
      ? undefined
      : sql`exists (
    select 1 from ${collections}
    join ${resources} as "collection_owner_resource"
      on ${ownerResource.id} = ${collections.ownerActorId}
    where ${collections.id} = ${resources.id} and ${ownerResource.iri} = ${actor}
  )`;
  if (kind === "collection" && type == null && !hasPublication) {
    return collectionOwner;
  }

  const shape = {
    ...(type == null ? {} : { "@type": [type] }),
    ...(actor == null || kind === "collection"
      ? {}
      : {
          [`${as}${kind === "activity" ? "actor" : "attributedTo"}`]: [
            { "@id": actor },
          ],
        }),
  };
  const matchesMetadata =
    publication === undefined
      ? sql`${revisionExpansions.document} @> ${JSON.stringify([shape])}::text::jsonb`
      : sql`exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(${revisionExpansions.document}) = 'array'
          then ${revisionExpansions.document} else '[]'::jsonb end
      ) as root(value)
      where root.value @> ${JSON.stringify(shape)}::text::jsonb
        and ${publishedPredicate(publication, sql`root.value`)}
    )`;
  const current = sql`exists (
    select 1 from ${resourceHeads}
    join ${resourceRevisions} on ${resourceRevisions.id} = ${resourceHeads.revisionId}
    join ${revisionExpansions} on ${revisionExpansions.revisionId} = ${resourceRevisions.id}
    where ${resourceHeads.resourceId} = ${resources.id}
      and ${resourceRevisions.kind} = 'snapshot'
      and ${revisionExpansions.outcome} = 'expanded'
      and ${readableRevision(viewer, resourceRevisions.id)}
      and ${matchesMetadata}
  )`;
  if (kind !== "collection" || type == null || hasPublication) {
    return and(current, collectionOwner);
  }
  // Managed collections can exist without a revision. Do not fall back
  // when a head exists but its metadata is unavailable or unreadable.
  return and(
    collectionOwner,
    sql`(${current} or (
    not exists (select 1 from ${resourceHeads} where ${resourceHeads.resourceId} = ${resources.id})
    and exists (
      select 1 from ${collections} where ${collections.id} = ${resources.id}
        and (${as}::text || ${collections.type}::text) = ${type}
    )
  ))`,
  );
}

/** @returns The filters applied to an already instance-scoped registry query. */
export function resourceFilterPredicate(
  viewer: Viewer,
  instanceId: Uuid,
  kind: "activity" | "object" | "collection",
  filter: ResourceFilter | null | undefined,
): SQL | undefined {
  if (filter == null) return undefined;
  const origin =
    filter.origin == null ? undefined : locallyOriginatedResource(resources.id);
  return and(
    origin !== undefined && filter.origin === "REMOTE" ? not(origin) : origin,
    active(filter.registered)
      ? timePredicate(resources.created, filter.registered)
      : undefined,
    active(filter.observed)
      ? sql`exists (
      select 1 from ${resourceRevisions}
      join ${revisionReceipts} on ${revisionReceipts.revisionId} = ${resourceRevisions.id}
      join ${activityDeliveries} on ${activityDeliveries.id} = ${revisionReceipts.deliveryId}
      where ${resourceRevisions.resourceId} = ${resources.id}
        and ${activityDeliveries.instanceId} = ${instanceId}
        and ${activityDeliveries.direction} = 'inbound'
        and ${readableRevision(viewer, resourceRevisions.id)}
        and ${timePredicate(activityDeliveries.created, filter.observed)}
    )`
      : undefined,
    metadataPredicate(viewer, kind, filter),
  );
}

/** @returns A stable cursor key for equivalent coerced filters. */
export function resourceFilterKey(
  filter: ResourceFilter | null | undefined,
): string {
  const range = (value: TimeBounds | null | undefined) =>
    active(value)
      ? [value.from?.toString() ?? null, value.before?.toString() ?? null]
      : null;
  return JSON.stringify([
    filter?.typeIri?.value ?? null,
    filter?.actorIri?.value ?? null,
    filter?.origin ?? null,
    range(filter?.published),
    range(filter?.registered),
    range(filter?.observed),
  ]);
}
