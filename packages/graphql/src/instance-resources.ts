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

import { createHash } from "node:crypto";

import {
  type Resource as ResourceRow,
  activityDeliveries,
  resourceRevisions,
  resources,
  revisionReceipts,
} from "@drfed/models/schema";
import { type Uuid, validateUuid } from "@drfed/models/uuid";
import type { AbsoluteIri } from "@drfed/search-query";
import { PothosValidationError } from "@pothos/core";
import { type SQL, and, count, desc, eq, inArray, sql } from "drizzle-orm";
import type { GraphQLResolveInfo } from "graphql";

import { ActivityDelivery } from "./activity-delivery/entry.ts";
import builder, { type UserContext } from "./builder.ts";
import { selectsTotalCount } from "./connection-count.ts";
import {
  type ResourceFilter,
  resourceFilterKey,
  resourceFilterPredicate,
} from "./instance-resource-filter.ts";
import {
  associatedResource,
  readableResourceNode,
  readableRevision,
  resourceOwnedByInstance,
} from "./readable.ts";
import { Resource } from "./resource.ts";

export const InstanceResourceConnection = builder.connectionObject<
  typeof Resource,
  { totalCount: number | undefined },
  false,
  false
>({
  name: "InstanceResourceConnection",
  type: Resource,
  edgesNullable: false,
  nodeNullable: false,
  fields: (t) => ({
    totalCount: t.int({
      description:
        "The number of readable resources of this kind associated with this instance before pagination.",
      resolve(connection) {
        if (connection.totalCount === undefined) {
          throw new Error("Instance resource count was not selected");
        }
        return connection.totalCount;
      },
    }),
  }),
});

type BrowseKind = "activity" | "object" | "collection";

function instanceResourceScope(ctx: UserContext, instanceId: Uuid): SQL {
  return sql`(${associatedResource(instanceId, resources.id)} and ${readableResourceNode(ctx, resources.id)})`;
}

/** @returns The readable resource in the authorized parent instance, or null. */
export function resolveInstanceResource(
  ctx: UserContext,
  instanceId: Uuid,
  resourceId: string,
): Promise<ResourceRow | null> {
  if (!validateUuid(resourceId)) return Promise.resolve(null);
  return findInstanceResource(ctx, instanceId, eq(resources.id, resourceId));
}

/** @returns The resource registered under this exact IRI, if in scope. */
export function resolveInstanceResourceByIri(
  ctx: UserContext,
  instanceId: Uuid,
  iri: AbsoluteIri,
): Promise<ResourceRow | null> {
  return findInstanceResource(ctx, instanceId, eq(resources.iri, iri.value));
}

async function findInstanceResource(
  ctx: UserContext,
  instanceId: Uuid,
  key: SQL,
): Promise<ResourceRow | null> {
  const [resource] = await ctx.db
    .select()
    .from(resources)
    .where(and(key, instanceResourceScope(ctx, instanceId)))
    .limit(1);
  return resource ?? null;
}

/** @returns The requested resources that pass the same scope as detail reads. */
export async function resolveInstanceResourcesByIds(
  ctx: UserContext,
  instanceId: Uuid,
  ids: readonly string[],
): Promise<ResourceRow[]> {
  if (ids.length > 100) {
    throw new PothosValidationError(
      "At most 100 resource IDs can be checked at once.",
    );
  }
  const validIds = ids.filter(validateUuid);
  if (validIds.length === 0) return [];
  return await ctx.db
    .select()
    .from(resources)
    .where(
      and(
        inArray(resources.id, validIds),
        instanceResourceScope(ctx, instanceId),
      ),
    );
}

/**
 * Finds the collections among the given IDs that are outside the scope of the
 * instance's resource lists and detail reads.  IDs of anything but a
 * collection are never among them.
 * @returns The IDs of the collections that the scope leaves out.
 */
export async function collectionsOutsideInstance(
  ctx: UserContext,
  instanceId: Uuid,
  ids: readonly Uuid[],
): Promise<ReadonlySet<Uuid>> {
  if (ids.length === 0) return new Set();
  const rows = await ctx.db
    .select({ id: resources.id })
    .from(resources)
    .where(
      and(
        inArray(resources.id, [...ids]),
        eq(resources.kind, "collection"),
        sql`not ${instanceResourceScope(ctx, instanceId)}`,
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

const cursorTime =
  /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,6})?Z$/u;

/** The most recent outbound deliveries listed with an activity's evidence. */
const recentOutboundDeliveries = 5;

/**
 * @returns Local ownership, the latest readable receipt, and for an activity
 * the deliveries this instance sent it in, for a scoped resource.
 */
export async function resolveInstanceResourceEvidence(
  ctx: UserContext,
  instanceId: Uuid,
  resourceId: string,
) {
  if (!validateUuid(resourceId)) return null;
  const [resource] = await ctx.db
    .select({
      kind: resources.kind,
      iri: resources.iri,
      ownedLocally: sql<boolean>`${resourceOwnedByInstance(instanceId, resources.id)}`,
    })
    .from(resources)
    .where(
      and(eq(resources.id, resourceId), instanceResourceScope(ctx, instanceId)),
    );
  if (resource === undefined) return null;

  const [latestObservation] = await ctx.db
    .select({
      deliveryId: activityDeliveries.id,
      sequence: resourceRevisions.sequence,
    })
    .from(resourceRevisions)
    .innerJoin(
      revisionReceipts,
      eq(revisionReceipts.revisionId, resourceRevisions.id),
    )
    .innerJoin(
      activityDeliveries,
      eq(activityDeliveries.id, revisionReceipts.deliveryId),
    )
    .where(
      and(
        eq(resourceRevisions.resourceId, resourceId),
        eq(activityDeliveries.instanceId, instanceId),
        eq(activityDeliveries.direction, "inbound"),
        readableRevision(ctx, resourceRevisions.id),
      ),
    )
    .orderBy(
      desc(activityDeliveries.created),
      desc(activityDeliveries.id),
      desc(resourceRevisions.sequence),
    )
    .limit(1);
  return {
    ownedLocally: resource.ownedLocally,
    latestObservation: latestObservation ?? null,
    outboundDeliveries:
      resource.kind === "activity"
        ? await findOutboundDeliveries(
            ctx,
            instanceId,
            resourceId,
            resource.iri,
          )
        : null,
  };
}

// A delivery keeps the activity's IRI even when the activity could not be
// looked up as it was sent, so both are matched.  The current instance is
// the sender; other instances' deliveries of the same activity are left out.
async function findOutboundDeliveries(
  ctx: UserContext,
  instanceId: Uuid,
  activityId: Uuid,
  activityIri: string,
) {
  const where = and(
    eq(activityDeliveries.instanceId, instanceId),
    eq(activityDeliveries.direction, "outbound"),
    sql`(${activityDeliveries.activityId} = ${activityId} or ${activityDeliveries.activityIri} = ${activityIri})`,
  );
  const [total] = await ctx.db
    .select({ count: count() })
    .from(activityDeliveries)
    .where(where);
  const recent = await ctx.db
    .select({ id: activityDeliveries.id })
    .from(activityDeliveries)
    .where(where)
    .orderBy(desc(activityDeliveries.created), desc(activityDeliveries.id))
    .limit(recentOutboundDeliveries);
  return {
    totalCount: total?.count ?? 0,
    recentIds: recent.map(({ id }) => id),
  };
}

type ResourceEvidence = NonNullable<
  Awaited<ReturnType<typeof resolveInstanceResourceEvidence>>
>;
const InstanceResourceObservation = builder
  .objectRef<NonNullable<ResourceEvidence["latestObservation"]>>(
    "InstanceResourceObservation",
  )
  .implement({
    fields: (t) => ({
      sequence: t.exposeInt("sequence", {
        description: "The exact revision preserved by the delivery.",
      }),
      deliveryId: t.globalID({
        resolve: ({ deliveryId }) => ({
          type: "ActivityDelivery",
          id: deliveryId,
        }),
      }),
    }),
  });

const InstanceResourceOutboundDeliveries = builder
  .objectRef<NonNullable<ResourceEvidence["outboundDeliveries"]>>(
    "InstanceResourceOutboundDeliveries",
  )
  .implement({
    description:
      "The deliveries this instance sent an activity in.  Separate from the inbound observation, which tells which revision a delivery preserved.",
    fields: (t) => ({
      totalCount: t.exposeInt("totalCount", {
        description: "The number of outbound deliveries of the activity.",
      }),
      recent: t.field({
        type: [ActivityDelivery],
        description: `Up to ${recentOutboundDeliveries} of those deliveries, newest first.`,
        async resolve({ recentIds }, _args, ctx) {
          if (recentIds.length === 0) return [];
          const rows = await ctx.db.query.activityDeliveries.findMany({
            where: { id: { in: recentIds } },
            with: { instance: { columns: { localId: true } } },
          });
          const byId = new Map(rows.map((row) => [row.id, row]));
          return recentIds.flatMap((id) => byId.get(id) ?? []);
        },
      }),
    }),
  });

export const InstanceResourceEvidence = builder
  .objectRef<ResourceEvidence>("InstanceResourceEvidence")
  .implement({
    fields: (t) => ({
      ownedLocally: t.exposeBoolean("ownedLocally"),
      latestObservation: t.expose("latestObservation", {
        type: InstanceResourceObservation,
        nullable: true,
      }),
      outboundDeliveries: t.expose("outboundDeliveries", {
        type: InstanceResourceOutboundDeliveries,
        nullable: true,
        description:
          "The deliveries this instance sent the activity in, or null if the resource is not an activity.",
      }),
    }),
  });

function parseCursor(
  cursor: string,
  instanceId: Uuid,
  kind: BrowseKind,
  filterKey: string,
) {
  const invalid = new PothosValidationError(
    "Invalid instance resource cursor.",
  );
  if (cursor.length > 256) throw invalid;
  const bytes = Buffer.from(cursor, "base64url");
  if (bytes.toString("base64url") !== cursor) throw invalid;
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalid;
  }
  if (!Array.isArray(value) || value.length !== 5) throw invalid;
  const [instance, resourceKind, filter, created, id] = value;
  if (
    instance !== instanceId ||
    resourceKind !== kind ||
    filter !== filterKey ||
    typeof created !== "string" ||
    !cursorTime.test(created) ||
    !validateUuid(id)
  ) {
    throw invalid;
  }
  try {
    return { created: Temporal.Instant.from(created), id };
  } catch {
    throw invalid;
  }
}

interface BrowseArguments {
  first?: number | null | undefined;
  after?: string | null | undefined;
  filter?: ResourceFilter | null | undefined;
}

/**
 * Lists resources for a parent instance already authorized by its type scope.
 * @param ctx The viewer and database.
 * @param instanceId The parent local instance ID.
 * @param kind The resource kind to list.
 * @param args Forward pagination arguments.
 * @param info The connection selection.
 * @returns A page of readable canonical resources and its optional total.
 */
export async function resolveInstanceResources(
  ctx: UserContext,
  instanceId: Uuid,
  kind: BrowseKind,
  args: BrowseArguments,
  info: GraphQLResolveInfo,
) {
  const first = args.first ?? 20;
  if (first < 0 || first > 100) {
    throw new PothosValidationError(
      "Instance resource first must be between 0 and 100.",
    );
  }
  const filterKey = createHash("sha256")
    .update(resourceFilterKey(args.filter))
    .digest("base64url");
  const after =
    args.after == null
      ? undefined
      : parseCursor(args.after, instanceId, kind, filterKey);
  // The registry has one row per resource. Association uses EXISTS, so each
  // matching resource contributes exactly once regardless of its receipts.
  const matched = ctx.db.$with("matched_instance_resources").as(
    ctx.db
      .select()
      .from(resources)
      .where(
        and(
          eq(resources.kind, kind),
          instanceResourceScope(ctx, instanceId),
          resourceFilterPredicate(ctx, instanceId, kind, args.filter),
        ),
      ),
  );
  const page = ctx.db
    .select()
    .from(matched)
    .where(
      after === undefined
        ? undefined
        : sql`(${matched.created}, ${matched.id}) <
      (${after.created.toString()}::timestamptz, ${after.id}::uuid)`,
    )
    .orderBy(desc(matched.created), desc(matched.id))
    .limit(first + 1)
    .as("instance_resource_page");

  const order = [desc(page.created), desc(page.id)] as const;
  let rows;
  let totalCount: number | undefined;
  if (selectsTotalCount(info)) {
    const totals = ctx.db
      .select({ total: count().as("total") })
      .from(matched)
      .as("instance_resource_totals");
    // Keep the total for empty pages and read the count and page in one statement.
    const result = await ctx.db
      .with(matched)
      .select({
        resource: {
          id: page.id,
          iri: page.iri,
          kind: page.kind,
          created: page.created,
        },
        total: totals.total,
      })
      .from(totals)
      .leftJoin(page, sql`true`)
      .orderBy(...order);
    rows = result.flatMap(({ resource }) =>
      resource == null ? [] : [resource],
    );
    totalCount = result[0]?.total ?? 0;
  } else {
    rows = await ctx.db
      .with(matched)
      .select()
      .from(page)
      .orderBy(...order);
  }
  const edges = rows.slice(0, first).map((node) => ({
    node,
    cursor: Buffer.from(
      JSON.stringify([
        instanceId,
        kind,
        filterKey,
        node.created.toString(),
        node.id,
      ]),
    ).toString("base64url"),
  }));
  return {
    edges,
    totalCount,
    pageInfo: {
      hasNextPage: rows.length > first,
      hasPreviousPage: false,
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges.at(-1)?.cursor ?? null,
    },
  };
}
