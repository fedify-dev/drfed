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

import type { Database, Transaction } from "@drfed/models";
import { PUBLIC_IRI } from "@drfed/models/resource";
import {
  type Account,
  accounts,
  activities,
  activityDeliveries,
  actors,
  addressing,
  collections,
  instanceMembers,
  instances,
  objects,
  resourceHeads,
  resourceRevisions,
  resources,
  revisionAddressing,
  revisionReceipts,
  revisionRelations,
} from "@drfed/models/schema";
import { type Uuid, validateUuid } from "@drfed/models/uuid";
import {
  type SQL,
  type SQLWrapper,
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  not,
  or,
  sql,
} from "drizzle-orm";
import { type PgColumn, alias } from "drizzle-orm/pg-core";

/**
 * The IRIs that address an activity or object to the public: the full one and
 * the compacted forms a JSON-LD document may carry.
 */
export const PUBLIC_IRIS: readonly string[] = [
  PUBLIC_IRI,
  "as:Public",
  "Public",
];

/** The tables of legacy typed rows, which {@link readableResource} reads. */
const LEGACY_TYPED_TABLES = [actors, objects, activities, collections] as const;

/**
 * Who reads, and the database to decide what they may read in.
 */
export interface Viewer {
  readonly db: Database | Transaction;
  readonly account?: Account;
  /**
   * The local instances the account is an accepted member of, when they were
   * already read, such as from rows locked to decide by them.  Without it,
   * they are read from `instance_members` where they are needed.
   */
  readonly memberships?: readonly Uuid[];
  /**
   * The inbound deliveries whose evidence counts, when they were locked to
   * decide by them.  A delivery not among them, such as one linked after they
   * were locked, opens nothing.  Without it, every delivery counts.
   */
  readonly deliveries?: readonly Uuid[];
}

/**
 * The local instances an account is an accepted member of; pending members,
 * who have been invited but have not accepted yet, do not count.
 * @returns A query of their IDs.
 */
export const memberInstances = (
  db: Database | Transaction,
  accountId: Uuid,
  ...conditions: SQL[]
) =>
  db
    .select({ instanceId: instanceMembers.instanceId })
    .from(instanceMembers)
    .innerJoin(instances, eq(instanceMembers.instanceId, instances.id))
    .where(
      and(
        eq(instanceMembers.accountId, accountId),
        isNotNull(instanceMembers.accepted),
        isNotNull(instances.localId),
        ...conditions,
      ),
    );

/**
 * Restricts rows to those of the local instances whose private records the
 * viewer may read: every local instance for an administrator, and those the
 * viewer is an accepted member of otherwise, as the `admin` and
 * `localInstanceMember` scopes decide for one instance.  Filtering rows by it
 * before paging keeps a connection from telling of rows the viewer may not
 * read.
 * @param viewer The viewer and the database.
 * @param instanceId The column of the instance a row belongs to.
 * @returns The condition on the column.
 */
export function viewableInstance(viewer: Viewer, instanceId: PgColumn): SQL {
  const { account, memberships } = viewer;
  if (account == null) return sql`false`;
  if (!account.admin && memberships != null) {
    return memberships.length === 0
      ? sql`false`
      : inArray(instanceId, [...memberships]);
  }
  return account.admin
    ? inArray(
        instanceId,
        viewer.db
          .select({ id: instances.id })
          .from(instances)
          .where(isNotNull(instances.localId)),
      )
    : inArray(instanceId, memberInstances(viewer.db, account.id));
}

// The predicates below are nested into queries on the same tables, so each
// subquery reads an alias of its own to never capture the outer row.  An
// alias renders as its name alone, so a FROM clause names its table as well.
const authors = alias(actors, "readable_authors");
const remoteActivities = alias(activities, "readable_remote_activities");
const remoteObjects = alias(objects, "readable_remote_objects");
const carriers = alias(activities, "readable_carriers");
const entries = alias(addressing, "readable_addressing");
const targets = alias(resources, "readable_targets");
const deliveries = alias(activityDeliveries, "readable_deliveries");
const visibleOwners = alias(actors, "visible_owners");
const ownedObjects = alias(objects, "visible_objects");
const ownedActivities = alias(activities, "visible_activities");
const ownedCollections = alias(collections, "visible_collections");
const typedActors = alias(actors, "legacy_typed_actors");
const typedObjects = alias(objects, "legacy_typed_objects");
const typedActivities = alias(activities, "legacy_typed_activities");
const typedCollections = alias(collections, "legacy_typed_collections");
const evidenced = alias(resourceRevisions, "evidenced_revisions");
const evidencedAddressing = alias(revisionAddressing, "evidenced_addressing");
const evidencedReceipts = alias(revisionReceipts, "evidenced_receipts");
const receiptDeliveries = alias(activityDeliveries, "receipt_deliveries");
const evidencedHeads = alias(resourceHeads, "evidenced_heads");
const listedRevisions = alias(resourceRevisions, "listed_revisions");

const associated = alias(resources, "associated_resource");
const associatedOwner = alias(actors, "associated_owner");
const associatedOwnerResource = alias(resources, "associated_owner_resource");
const associatedRevisions = alias(resourceRevisions, "associated_revisions");
const associatedRelations = alias(revisionRelations, "associated_relations");
const associatedReceipts = alias(revisionReceipts, "associated_receipts");
const associatedDeliveries = alias(activityDeliveries, "associated_deliveries");
const requestedInstance = alias(instances, "requested_instance");

// Whether a delivery's evidence counts, as `Viewer.deliveries` tells.
const countedDelivery = (viewer: Viewer, deliveryId: PgColumn): SQL => {
  const counted = viewer.deliveries;
  if (counted == null) return sql`true`;
  return counted.length === 0 ? sql`false` : inArray(deliveryId, [...counted]);
};

const canReadInstance = (viewer: Viewer, instanceId: Uuid): SQL => sql`exists (
  select 1 from ${instances} ${requestedInstance}
  where ${requestedInstance.id} = ${instanceId}
    and ${viewableInstance(viewer, requestedInstance.id)}
)`;

// PostgreSQL rounds timestamp inputs to microseconds. Round down so an
// observation just after a sub-microsecond cutoff cannot qualify.
const storedObservationCutoff = (cutoff: Temporal.Instant): string =>
  cutoff
    .round({ smallestUnit: "microsecond", roundingMode: "floor" })
    .toString();

// These conditions share the resource and revision aliases bound by callers.
const typedOwner = sql`case ${associated.kind}
  when 'activity' then (
    select ${activities.actorId} from ${activities}
    where ${activities.id} = ${associated.id}
  )
  when 'object' then (
    select ${objects.actorId} from ${objects}
    where ${objects.id} = ${associated.id}
  )
  when 'collection' then (
    select ${collections.ownerActorId} from ${collections}
    where ${collections.id} = ${associated.id}
  )
end`;

const localTypedOwner = (instanceId?: Uuid): SQL => sql`exists (
  select 1 from ${actors} ${associatedOwner}
  where ${associatedOwner.localId} is not null
    and ${associatedOwner.id} = ${typedOwner}
    ${instanceId == null ? sql.empty() : sql`and ${associatedOwner.instanceId} = ${instanceId}`}
)`;

const localRevisionOwner = (instanceId: Uuid): SQL => sql`(
  ${associatedRevisions.capture} = 'local'
  and ${typedOwner} is null
  and exists (
    select 1 from ${revisionRelations} ${associatedRelations}
    join ${resources} ${associatedOwnerResource}
      on ${associatedOwnerResource.iri} = ${associatedRelations.targetIri}
    join ${actors} ${associatedOwner}
      on ${associatedOwner.id} = ${associatedOwnerResource.id}
    where ${associatedRelations.revisionId} = ${associatedRevisions.id}
      and ${associatedRelations.representation} = 'reference'
      and ${associatedRelations.property} = case ${associated.kind}
        when 'activity' then 'actor'
        when 'object' then 'attributedTo'
      end
      and ${associatedOwner.localId} is not null
      and ${associatedOwner.instanceId} = ${instanceId}
  )
)`;

const inboundReceipt = (instanceId: Uuid, cutoff?: string): SQL =>
  sql`exists (
    select 1 from ${revisionReceipts} ${associatedReceipts}
    join ${activityDeliveries} ${associatedDeliveries}
      on ${associatedDeliveries.id} = ${associatedReceipts.deliveryId}
    where ${associatedReceipts.revisionId} = ${associatedRevisions.id}
      and ${associatedDeliveries.direction} = 'inbound'
      and ${associatedDeliveries.instanceId} = ${instanceId}
      ${cutoff == null ? sql.empty() : sql`and ${associatedDeliveries.created} <= ${cutoff}::timestamptz`}
  )`;

/** @returns Whether the same local ownership rule used by association matches. */
export function resourceOwnedByInstance(instanceId: Uuid, id: SQLWrapper): SQL {
  return resourceAssociation(instanceId, id, false);
}

/**
 * Restricts canonical resources to those owned or preserved by the requested
 * instance. Independent of viewer access and revision selection: callers
 * must still authorize the resulting resource or revision.
 * @returns The condition on a resource ID in the outer query.
 */
export function associatedResource(instanceId: Uuid, id: SQLWrapper): SQL {
  return resourceAssociation(instanceId, id, true);
}

function resourceAssociation(
  instanceId: Uuid,
  id: SQLWrapper,
  includeReceipts: boolean,
): SQL {
  return sql`exists (
    select 1 from ${resources} ${associated}
    where ${associated.id} = ${id}
      and ${associated.kind} in ('activity', 'object', 'collection')
      and (
        ${localTypedOwner(instanceId)}
        or exists (
          select 1 from ${resourceRevisions} ${associatedRevisions}
          where ${associatedRevisions.resourceId} = ${associated.id}
            and (${localRevisionOwner(instanceId)}${includeReceipts ? sql` or ${inboundReceipt(instanceId)}` : sql.empty()})
        )
      )
  )`;
}

/** @returns Whether DrFed has local ownership or a local save for the resource. */
export function locallyOriginatedResource(id: SQLWrapper): SQL {
  return sql`exists (
    select 1 from ${resources} ${associated}
    where ${associated.id} = ${id} and (
      ${localTypedOwner()}
      or exists (
        select 1 from ${resourceRevisions} ${associatedRevisions}
        where ${associatedRevisions.resourceId} = ${associated.id}
          and ${associatedRevisions.capture} = 'local'
      )
    )
  )`;
}

/**
 * Matches only the readable state of an object evidenced in the requested
 * local instance at the inclusive cutoff. Select by sequence before applying
 * readability, document predicates, or pagination; never fall back.
 * Includes readable deletion and unavailable markers so callers can
 * distinguish them from a snapshot.
 * @returns A condition for a scoped point lookup on the outer revision row.
 *          For bulk selection, use {@link selectReadableAsOfObjects}.
 */
export function readableAsOfObjectRevision(
  viewer: Viewer,
  instanceId: Uuid,
  cutoff: Temporal.Instant,
  revision: Pick<typeof resourceRevisions, "id" | "resourceId">,
): SQL {
  const storedCutoff = storedObservationCutoff(cutoff);
  return sql`(
    ${canReadInstance(viewer, instanceId)}
    and ${revision.id} = (
      select ${associatedRevisions.id}
      from ${resourceRevisions} ${associatedRevisions}
      join ${resources} ${associated}
        on ${associated.id} = ${associatedRevisions.resourceId}
      where ${associatedRevisions.resourceId} = ${revision.resourceId}
        and ${associated.kind} = 'object'
        and (
          (
            ${associatedRevisions.created} <= ${storedCutoff}::timestamptz
            and (${localTypedOwner(instanceId)} or ${localRevisionOwner(instanceId)})
          )
          or ${inboundReceipt(instanceId, storedCutoff)}
        )
      order by ${associatedRevisions.sequence} desc
      limit 1
    )
    and ${readableRevision(viewer, revision.id)}
  )`;
}

/**
 * Selects one evidenced state per object for bulk search in a local instance.
 * The cutoff is inclusive: local revisions use storage time; inbound receipts
 * use request arrival. The highest eligible sequence wins before readability
 * is applied. A readable whiteout or unavailable marker remains the selected
 * state, so document filters on the returned relation never cause fallback.
 * @returns A relation of authorized revision IDs, resource IDs, and state kinds.
 *          Callers can join expansions and apply document filters to it.
 */
export function selectReadableAsOfObjects(
  viewer: Viewer,
  instanceId: Uuid,
  cutoff: Temporal.Instant,
) {
  const storedCutoff = storedObservationCutoff(cutoff);
  const actorInInstance = sql`${associatedOwner.instanceId} = ${instanceId}
    and ${associatedOwner.localId} is not null`;
  const objectResource = sql`${associated.id} = ${associatedRevisions.resourceId}
    and ${associated.kind} = 'object'`;
  const candidate = sql`${associatedRevisions.id}, ${associatedRevisions.resourceId},
    ${associatedRevisions.sequence}`;

  // Start from instance evidence rather than probing the history of every
  // revision in the store. Use the earliest evidence for the winning revision
  // so a repeat receipt does not move it to a later page position.
  const selected = sql`(
    select distinct on (evidence.resource_id) evidence.id, evidence.observed
    from (
      select ${candidate}, ${associatedRevisions.created} as observed
      from ${actors} ${associatedOwner}
      join ${objects} on ${objects.actorId} = ${associatedOwner.id}
      join ${resourceRevisions} ${associatedRevisions}
        on ${associatedRevisions.resourceId} = ${objects.id}
      join ${resources} ${associated} on ${objectResource}
      where ${actorInInstance}
        and ${associatedRevisions.created} <= ${storedCutoff}::timestamptz

      union all

      select ${candidate}, ${associatedRevisions.created} as observed
      from ${actors} ${associatedOwner}
      join ${resources} ${associatedOwnerResource}
        on ${associatedOwnerResource.id} = ${associatedOwner.id}
      join ${revisionRelations} ${associatedRelations}
        on ${associatedRelations.targetIri} = ${associatedOwnerResource.iri}
      join ${resourceRevisions} ${associatedRevisions}
        on ${associatedRevisions.id} = ${associatedRelations.revisionId}
      join ${resources} ${associated} on ${objectResource}
      where ${actorInInstance}
        and ${associatedRelations.property} = 'attributedTo'
        and ${associatedRelations.representation} = 'reference'
        and ${associatedRevisions.capture} = 'local'
        and ${associatedRevisions.created} <= ${storedCutoff}::timestamptz
        and not exists (
          select 1 from ${objects} where ${objects.id} = ${associated.id}
        )

      union all

      select ${candidate}, ${associatedDeliveries.created} as observed
      from ${activityDeliveries} ${associatedDeliveries}
      join ${revisionReceipts} ${associatedReceipts}
        on ${associatedReceipts.deliveryId} = ${associatedDeliveries.id}
      join ${resourceRevisions} ${associatedRevisions}
        on ${associatedRevisions.id} = ${associatedReceipts.revisionId}
      join ${resources} ${associated} on ${objectResource}
      where ${associatedDeliveries.instanceId} = ${instanceId}
        and ${associatedDeliveries.direction} = 'inbound'
        and ${associatedDeliveries.created} <= ${storedCutoff}::timestamptz
    ) evidence
    order by evidence.resource_id, evidence.sequence desc, evidence.observed
  ) selected`;

  return viewer.db
    .select({
      id: resourceRevisions.id,
      resourceId: resourceRevisions.resourceId,
      kind: resourceRevisions.kind,
      observed: sql<Temporal.Instant>`selected.observed`
        .mapWith(resourceRevisions.created)
        .as("observed"),
    })
    .from(resourceRevisions)
    .innerJoin(selected, sql`selected.id = ${resourceRevisions.id}`)
    .where(
      and(
        canReadInstance(viewer, instanceId),
        readableRevision(viewer, resourceRevisions.id),
      ),
    )
    .as("readable_as_of_objects");
}

const remoteActivity = (id: SQLWrapper): SQL => sql`exists (
  select 1 from ${activities} ${remoteActivities}
  join ${actors} ${authors} on ${authors.id} = ${remoteActivities.actorId}
  where ${remoteActivities.id} = ${id} and ${authors.localId} is null
)`;

const remoteObject = (id: SQLWrapper): SQL => sql`exists (
  select 1 from ${objects} ${remoteObjects}
  join ${actors} ${authors} on ${authors.id} = ${remoteObjects.actorId}
  where ${remoteObjects.id} = ${id} and ${authors.localId} is null
)`;

const addressedPublicly = (id: SQLWrapper): SQL => sql`exists (
  select 1 from ${addressing} ${entries}
  join ${resources} ${targets} on ${targets.id} = ${entries.targetId}
  where ${entries.sourceId} = ${id} and ${inArray(targets.iri, PUBLIC_IRIS)}
)`;

// Whether an instance the viewer may read received the activity, by one of
// its deliveries the mark says carried what is opened.
const received = (viewer: Viewer, id: SQLWrapper, mark: PgColumn): SQL =>
  sql`exists (
    select 1 from ${activityDeliveries} ${deliveries}
    where ${deliveries.activityId} = ${id}
      and ${deliveries.direction} = 'inbound'
      and ${mark}
      and ${viewableInstance(viewer, deliveries.instanceId)}
      and ${countedDelivery(viewer, deliveries.id)}
  )`;

// True for anything but an activity of a remote actor.
const readableActivity = (viewer: Viewer, id: SQLWrapper): SQL =>
  sql`(not ${remoteActivity(id)} or ${addressedPublicly(id)} or ${received(viewer, id, deliveries.carriedSnapshot)})`;

// True for anything but an object of a remote actor.  Only the activity that
// carried the stored version opens it, since a later one may carry another;
// one whose activity row is gone stays closed, since a missing row proves
// nothing of who may read it.  That activity being public opens only an
// object embedded in it, since of one fetched apart it made public no more
// than the IRI.  Receiving that activity opens it only by a delivery that
// carried the object as stored too, since one fetched apart from the activity
// may differ from fetch to fetch.
const readableObject = (viewer: Viewer, id: SQLWrapper): SQL =>
  sql`(not ${remoteObject(id)} or ${addressedPublicly(id)} or exists (
    select 1 from ${objects} ${remoteObjects}
    join ${activities} ${carriers} on ${carriers.id} = ${remoteObjects.activityId}
    where ${remoteObjects.id} = ${id}
      and (
        (not ${remoteObjects.fetched} and ${addressedPublicly(carriers.id)})
        or ${received(viewer, carriers.id, deliveries.carriedObjectSnapshot)}
      )
  ))`;

/**
 * Restricts resources to those the viewer may read.  Received content is an
 * inbox's, which ActivityPub filters by the requester's permission (5.2) and
 * opens without authentication only when addressed to the public (5.6):
 *
 *  -  An administrator reads everything.
 *  -  An activity of a remote actor is readable when it is addressed to the
 *     public, or when one of the local instances the viewer is a member of
 *     received it, i.e. an inbound delivery to it is linked to the activity
 *     and carried it as stored.  A delivery of the same IRI with other
 *     contents stays linked but opens nothing.
 *  -  An object of a remote actor is readable when it is addressed to the
 *     public, when the activity that carried it embedded in it is, or when
 *     one of the local instances the viewer is a member of received that
 *     activity and the object as stored with it.  An object fetched apart
 *     from the activity is opened neither by the activity being public nor
 *     by a delivery but one that fetched it as stored.
 *  -  Everything else, including the activities and objects of local actors
 *     whatever their addressing, is readable.
 *
 * Filtering rows by it before paging keeps a connection from telling of rows
 * the viewer may not read.
 * @param viewer The viewer and the database.
 * @param id The resource ID in an outer query.
 * @returns The condition on the ID.
 */
export function readableResource(viewer: Viewer, id: SQLWrapper): SQL {
  if (viewer.account?.admin === true) return sql`true`;
  return sql`(${readableActivity(viewer, id)} and ${readableObject(viewer, id)})`;
}

/**
 * Excludes deleted actors and objects, including resources authored or
 * owned by deleted actors.  Revisions do not use it: a deletion appends a
 * whiteout, and the history before it stays readable, as
 * {@link readableRevision} tells.
 * @param id The resource ID in an outer query.
 * @returns The condition on the ID.
 */
export function visibleResource(id: SQLWrapper): SQL {
  return sql`not exists (
    select 1 from ${actors} ${visibleOwners}
    where ${visibleOwners.id} = ${id} and ${visibleOwners.deleted} is not null
  ) and not exists (
    select 1 from ${objects} ${ownedObjects}
    join ${actors} ${visibleOwners} on ${visibleOwners.id} = ${ownedObjects.actorId}
    where ${ownedObjects.id} = ${id}
      and (${ownedObjects.deleted} is not null or ${visibleOwners.deleted} is not null)
  ) and not exists (
    select 1 from ${activities} ${ownedActivities}
    join ${actors} ${visibleOwners} on ${visibleOwners.id} = ${ownedActivities.actorId}
    where ${ownedActivities.id} = ${id} and ${visibleOwners.deleted} is not null
  ) and not exists (
    select 1 from ${collections} ${ownedCollections}
    join ${actors} ${visibleOwners} on ${visibleOwners.id} = ${ownedCollections.ownerActorId}
    where ${ownedCollections.id} = ${id} and ${visibleOwners.deleted} is not null
  )`;
}

/**
 * Matches a resource with a legacy typed row, whose readability
 * {@link readableResource} decides by that row.  It is the only place
 * {@link readableRevision} reads legacy typed tables, so that it goes when
 * they do.
 * @param id The resource ID in an outer query.
 * @returns The condition on the ID.
 */
function legacyTypedRow(id: SQLWrapper): SQL {
  return sql`(exists (
    select 1 from ${actors} ${typedActors} where ${typedActors.id} = ${id}
  ) or exists (
    select 1 from ${objects} ${typedObjects} where ${typedObjects.id} = ${id}
  ) or exists (
    select 1 from ${activities} ${typedActivities} where ${typedActivities.id} = ${id}
  ) or exists (
    select 1 from ${collections} ${typedCollections} where ${typedCollections.id} = ${id}
  ))`;
}

/**
 * Restricts revisions to those the viewer may read.  An administrator reads
 * every revision.  Anyone else reads a revision by evidence of that
 * particular revision, never by the current state of its resource:
 *
 *  -  DrFed saved it for a local actor, so it is readable by anyone, with
 *     its blind recipients and whether published or not, as
 *     `Object.document` is.
 *  -  Its own addressing is public.
 *  -  A receipt links it to an inbound delivery to a local instance the
 *     viewer may read, as {@link viewableInstance} tells.
 *  -  It is the current revision of a resource with a legacy typed row that
 *     {@link readableResource} lets the viewer read, since that row
 *     describes only its current version.
 *
 * What a revision embeds, and the revisions its embedded documents came
 * from, never decide whether it is readable: a document recording its
 * sources reads as the same document pasted without them.  Only following
 * a source to its revision checks that revision.
 *
 * A later revision being restricted, or deleted, hides no earlier one that
 * was public, and a later delivery or public revision of the same IRI opens
 * no earlier private one.  A revision of a deleted resource, or of one
 * whose author is deleted, stays readable to whoever may read it.
 * @param viewer The viewer and the database.
 * @param id The revision ID in an outer query.
 * @returns The condition on the ID.
 */
export function readableRevision(viewer: Viewer, id: SQLWrapper): SQL {
  if (viewer.account?.admin === true) return sql`true`;
  return sql`exists (
    select 1 from ${resourceRevisions} ${evidenced}
    where ${evidenced.id} = ${id} and (
      ${evidenced.capture} = 'local'
      or exists (
        select 1 from ${revisionAddressing} ${evidencedAddressing}
        where ${evidencedAddressing.revisionId} = ${evidenced.id}
          and ${inArray(evidencedAddressing.iri, PUBLIC_IRIS)}
      )
      or exists (
        select 1 from ${revisionReceipts} ${evidencedReceipts}
        join ${activityDeliveries} ${receiptDeliveries}
          on ${receiptDeliveries.id} = ${evidencedReceipts.deliveryId}
        where ${evidencedReceipts.revisionId} = ${evidenced.id}
          and ${receiptDeliveries.direction} = 'inbound'
          and ${viewableInstance(viewer, receiptDeliveries.instanceId)}
          and ${countedDelivery(viewer, receiptDeliveries.id)}
      )
      or (
        exists (
          select 1 from ${resourceHeads} ${evidencedHeads}
          where ${evidencedHeads.resourceId} = ${evidenced.resourceId}
            and ${evidencedHeads.revisionId} = ${evidenced.id}
        )
        and ${legacyTypedRow(evidenced.resourceId)}
        and ${readableResource(viewer, evidenced.resourceId)}
      )
    )
  )`;
}

/**
 * Restricts resources to those the viewer may know of as `Resource` nodes:
 * those {@link readableResource} lets the viewer read, and those with a
 * revision the viewer may read, as {@link readableRevision} tells.  A
 * resource's current state, which its legacy typed row describes, may be
 * restricted after an earlier revision was public or received; that hides
 * neither the revision nor the resource it is read through.  The typed
 * details of the resource still follow {@link readableResource}.
 * @param viewer The viewer and the database.
 * @param id The resource ID in an outer query.
 * @returns The condition on the ID.
 */
export function readableResourceNode(viewer: Viewer, id: SQLWrapper): SQL {
  if (viewer.account?.admin === true) return sql`true`;
  return sql`(${readableResource(viewer, id)} or exists (
    select 1 from ${resourceRevisions} ${listedRevisions}
    where ${listedRevisions.resourceId} = ${id}
      and ${readableRevision(viewer, listedRevisions.id)}
  ))`;
}

/**
 * Finds the revisions among the given IDs that the viewer may not read, as
 * {@link readableRevision} decides.  IDs of no stored revision are never
 * among them.  A local write takes it to check the sources a writer
 * declares, so that a writer embeds as a snapshot or derivation only what
 * they may read.
 * @returns The IDs the viewer may not read.
 */
export async function unreadableRevisions(
  viewer: Viewer,
  ids: readonly Uuid[],
): Promise<ReadonlySet<Uuid>> {
  if (ids.length === 0 || viewer.account?.admin === true) return new Set();
  const rows = await viewer.db
    .select({ id: resourceRevisions.id })
    .from(resourceRevisions)
    .where(
      and(
        inArray(resourceRevisions.id, [...new Set(ids)]),
        not(readableRevision(viewer, resourceRevisions.id)),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

/**
 * Finds the revisions among the given IDs that an account may not read, as
 * {@link readableRevision} decides, by the account as stored rather than as
 * a request loaded it.  With `lock`, it first locks `FOR SHARE` the rows the
 * decision reads that can change apart from the revisions: the account row,
 * its `instance_members` rows, the canonical `resources`, legacy typed, and
 * `resource_heads` rows of the revisions' resources, and the inbound
 * `activity_deliveries` rows whose evidence may open them.  A transaction that
 * changes any of them then waits until the one that locked them ends.  The
 * resources are locked in the order revision writers lock them, the
 * canonical row first and the current revision last, so that a writer waits
 * at its first lock instead of in a cycle.  Memberships are decided by the
 * rows locked, since a membership replaced while the lock waited would be
 * seen by a later statement without a lock, and evidence is counted only
 * from the deliveries locked, since one linked after them is not held.
 * @param db The database, or the transaction to read and lock in.
 * @param accountId The account that reads.
 * @param ids The revision IDs.
 * @param lock Whether to lock the rows the decision reads.
 * @returns The IDs the account may not read.
 */
export async function unreadableRevisionsOf(
  db: Database | Transaction,
  accountId: Uuid,
  ids: readonly Uuid[],
  lock: boolean,
): Promise<ReadonlySet<Uuid>> {
  if (ids.length === 0) return new Set();
  const accountQuery = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, accountId));
  const [account] = await (lock ? accountQuery.for("share") : accountQuery);
  if (account == null) return await unreadableRevisions({ db }, ids);
  if (!lock || account.admin) {
    return await unreadableRevisions({ db, account }, ids);
  }
  const revisionIds = [...new Set(ids)];
  const sourceResources = db
    .select({ id: resourceRevisions.resourceId })
    .from(resourceRevisions)
    .where(inArray(resourceRevisions.id, revisionIds));
  const members = await db
    .select({
      instanceId: instanceMembers.instanceId,
      accepted: instanceMembers.accepted,
      local: instances.localId,
    })
    .from(instanceMembers)
    .innerJoin(instances, eq(instanceMembers.instanceId, instances.id))
    .where(eq(instanceMembers.accountId, accountId))
    .for("share", { of: instanceMembers });
  // PostgreSQL locks the rows after sorting them.
  await db
    .select({ id: resources.id })
    .from(resources)
    .where(inArray(resources.id, sourceResources))
    .orderBy(asc(resources.id))
    .for("share");
  for (const table of LEGACY_TYPED_TABLES) {
    // One table after another, in the order of the tables.
    // oxlint-disable-next-line no-await-in-loop
    await db
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, sourceResources))
      .orderBy(asc(table.id))
      .for("share");
  }
  await db
    .select({ resourceId: resourceHeads.resourceId })
    .from(resourceHeads)
    .where(inArray(resourceHeads.resourceId, sourceResources))
    .orderBy(asc(resourceHeads.resourceId))
    .for("share");
  // The inbound deliveries that may open a source: those with a receipt of
  // one, and those linked to the activity of a source or to the activity
  // that carried an object of one.  Each recomputation of what a delivery
  // carried locks its row first, so it waits instead of taking receipts or
  // marks away after the check.
  const evidence = await db
    .select({ id: activityDeliveries.id })
    .from(activityDeliveries)
    .where(
      and(
        eq(activityDeliveries.direction, "inbound"),
        or(
          inArray(
            activityDeliveries.id,
            db
              .select({ id: revisionReceipts.deliveryId })
              .from(revisionReceipts)
              .where(inArray(revisionReceipts.revisionId, revisionIds)),
          ),
          inArray(activityDeliveries.activityId, sourceResources),
          inArray(
            activityDeliveries.activityId,
            db
              .select({ id: objects.activityId })
              .from(objects)
              .where(inArray(objects.id, sourceResources)),
          ),
        ),
      ),
    )
    .orderBy(asc(activityDeliveries.id))
    .for("share");
  const memberships = members
    .filter(({ accepted, local }) => accepted != null && local != null)
    .map(({ instanceId }) => instanceId);
  return await unreadableRevisions(
    { db, account, memberships, deliveries: evidence.map(({ id }) => id) },
    ids,
  );
}

/**
 * Checks the sources a local write declares as an account reads revisions,
 * for the `unreadableRevisions` option of `previewLocalWrite()` and
 * `commitLocalWrite()`.  A preview's check locks nothing; a commit's check
 * runs in the commit's transaction and locks the rows it decides by, as
 * {@link unreadableRevisionsOf} does, so that a permission change waits for
 * the commit instead of landing between the check and the save.
 * @param db The database.
 * @param accountId The account that writes.
 * @returns The check.
 */
export const unreadableSources =
  (db: Database, accountId: Uuid) =>
  (ids: readonly Uuid[], tx?: Transaction): Promise<ReadonlySet<Uuid>> =>
    unreadableRevisionsOf(tx ?? db, accountId, ids, tx != null);

/**
 * Finds the resources among the given IDs that the viewer may not read, as
 * {@link readableResource} decides.  IDs of anything but a resource are never
 * among them.
 * @returns The IDs the viewer may not read.
 */
export async function unreadableResources(
  viewer: Viewer,
  ids: readonly Uuid[],
): Promise<ReadonlySet<Uuid>> {
  if (ids.length === 0 || viewer.account?.admin === true) return new Set();
  const rows = await viewer.db
    .select({ id: resources.id })
    .from(resources)
    .where(
      and(
        inArray(resources.id, [...ids]),
        not(readableResource(viewer, resources.id)),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

/**
 * Determines whether the viewer may read the resource.
 * @returns Whether {@link readableResource} holds for it.
 */
export const isReadableResource = async (
  viewer: Viewer,
  id: Uuid,
): Promise<boolean> => !(await unreadableResources(viewer, [id])).has(id);

/**
 * Finds the resources among the given IDs that the viewer may not know of as
 * `Resource` nodes, as {@link readableResourceNode} decides.  IDs of anything
 * but a resource are never among them.
 * @returns The IDs the viewer may not know of.
 */
export async function unreadableResourceNodes(
  viewer: Viewer,
  ids: readonly Uuid[],
): Promise<ReadonlySet<Uuid>> {
  if (ids.length === 0 || viewer.account?.admin === true) return new Set();
  const rows = await viewer.db
    .select({ id: resources.id })
    .from(resources)
    .where(
      and(
        inArray(resources.id, [...new Set(ids)]),
        not(readableResourceNode(viewer, resources.id)),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

/**
 * Determines whether the viewer may know of the resource as a `Resource`
 * node.
 * @returns Whether {@link readableResourceNode} holds for it.
 */
export const isReadableResourceNode = async (
  viewer: Viewer,
  id: Uuid,
): Promise<boolean> => !(await unreadableResourceNodes(viewer, [id])).has(id);

const uuidOf = (node: unknown, key: "id" | "resourceId"): Uuid | null =>
  node != null &&
  typeof node === "object" &&
  key in node &&
  validateUuid((node as Record<typeof key, unknown>)[key])
    ? ((node as Record<typeof key, unknown>)[key] as Uuid)
    : null;

/**
 * Tells the resource a Relay node belongs to without being its typed detail,
 * as a revision belongs to its resource.  Such a node is hidden by its own
 * readability, as {@link readableRevision} tells, and nothing of its
 * resource's, such as a deletion, hides it.
 * @returns The resource ID, or null for any other node.
 */
export const owningResourceOf = (node: unknown): Uuid | null =>
  uuidOf(node, "resourceId");

/** How {@link hideUnreadableNodes} checks a node. */
type NodeKind = "revision" | "resource" | "typed";

/**
 * Replaces the Relay nodes the viewer may not read by null, as if they did
 * not exist.  Activities, objects, and resources share their IDs, so the
 * caller tells which nodes are `Resource` nodes, which are checked by
 * {@link readableResourceNode}; the ID of any other node tells whether
 * {@link readableResource} lets the viewer read it.  A node that belongs to a
 * resource, such as a revision, is checked by {@link readableRevision}
 * instead, as {@link owningResourceOf} tells.
 * @param viewer The viewer and the database.
 * @param nodes The resolved nodes.
 * @param resourceNodes Whether the node at each index is a `Resource` node.
 * @returns The nodes, in the same order.
 */
export async function hideUnreadableNodes(
  viewer: Viewer,
  nodes: readonly unknown[],
  resourceNodes: readonly boolean[] = [],
): Promise<unknown[]> {
  const kindOf = (node: unknown, index: number): NodeKind =>
    owningResourceOf(node) != null
      ? "revision"
      : resourceNodes[index] === true
        ? "resource"
        : "typed";
  const kinds = nodes.map((node, index) => kindOf(node, index));
  const idsOf = (kind: NodeKind) =>
    nodes.map((node, index) =>
      kinds[index] === kind ? uuidOf(node, "id") : null,
    );
  const ids = {
    revision: idsOf("revision"),
    resource: idsOf("resource"),
    typed: idsOf("typed"),
  };
  const present = (list: readonly (Uuid | null)[]) =>
    list.filter((id) => id != null);
  const [hiddenTyped, hiddenResources, hiddenRevisions] = await Promise.all([
    unreadableResources(viewer, present(ids.typed)),
    unreadableResourceNodes(viewer, present(ids.resource)),
    unreadableRevisions(viewer, present(ids.revision)),
  ]);
  return nodes.map((node, index) => {
    const kind: NodeKind = kinds[index] ?? "typed";
    const id = ids[kind][index];
    if (kind === "revision") {
      return id == null || hiddenRevisions.has(id) ? null : node;
    }
    const hidden = kind === "resource" ? hiddenResources : hiddenTyped;
    return id != null && hidden.has(id) ? null : node;
  });
}
