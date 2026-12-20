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

import { defineRelations } from "drizzle-orm";

import * as schema from "./schema.ts";

export const relations = defineRelations(schema, (r) => ({
  resourceRevisions: {
    resource: r.one.resources({
      from: r.resourceRevisions.resourceId,
      to: r.resources.id,
      optional: false,
    }),
    addressing: r.many.revisionAddressing({
      from: r.resourceRevisions.id,
      to: r.revisionAddressing.revisionId,
    }),
    relations: r.many.revisionRelations({
      from: r.resourceRevisions.id,
      to: r.revisionRelations.revisionId,
    }),
    receipts: r.many.revisionReceipts({
      from: r.resourceRevisions.id,
      to: r.revisionReceipts.revisionId,
    }),
    embeddings: r.many.revisionEmbeddings({
      from: r.resourceRevisions.id,
      to: r.revisionEmbeddings.revisionId,
      alias: "embeddings",
    }),
  },
  resourceHeads: {
    resource: r.one.resources({
      from: r.resourceHeads.resourceId,
      to: r.resources.id,
      optional: false,
    }),
    revision: r.one.resourceRevisions({
      from: [r.resourceHeads.resourceId, r.resourceHeads.revisionId],
      to: [r.resourceRevisions.resourceId, r.resourceRevisions.id],
      optional: false,
    }),
  },
  revisionAddressing: {
    revision: r.one.resourceRevisions({
      from: r.revisionAddressing.revisionId,
      to: r.resourceRevisions.id,
      optional: false,
    }),
  },
  revisionRelations: {
    revision: r.one.resourceRevisions({
      from: r.revisionRelations.revisionId,
      to: r.resourceRevisions.id,
      optional: false,
    }),
  },
  revisionEmbeddings: {
    revision: r.one.resourceRevisions({
      from: r.revisionEmbeddings.revisionId,
      to: r.resourceRevisions.id,
      optional: false,
      alias: "embeddings",
    }),
    source: r.one.resourceRevisions({
      from: r.revisionEmbeddings.sourceRevisionId,
      to: r.resourceRevisions.id,
      optional: false,
    }),
  },
  revisionReceipts: {
    revision: r.one.resourceRevisions({
      from: r.revisionReceipts.revisionId,
      to: r.resourceRevisions.id,
      optional: false,
    }),
    delivery: r.one.activityDeliveries({
      from: r.revisionReceipts.deliveryId,
      to: r.activityDeliveries.id,
      optional: false,
    }),
  },
  keys: {
    versions: r.many.keyVersions({ from: r.keys.id, to: r.keyVersions.keyId }),
  },
  keyVersions: {
    key: r.one.keys({
      from: r.keyVersions.keyId,
      to: r.keys.id,
      optional: false,
    }),
    activityDeliveries: r.many.activityDeliveries({
      from: r.keyVersions.id,
      to: r.activityDeliveries.verificationKeyId,
    }),
  },
  activityDeliveries: {
    revisionReceipts: r.many.revisionReceipts({
      from: r.activityDeliveries.id,
      to: r.revisionReceipts.deliveryId,
    }),
    instance: r.one.instances({
      from: r.activityDeliveries.instanceId,
      to: r.instances.id,
      optional: false,
    }),
    actor: r.one.actors({
      from: r.activityDeliveries.actorId,
      to: r.actors.id,
      where: { deleted: { isNull: true } },
    }),
    actorLinks: r.many.activityDeliveryActors({
      from: r.activityDeliveries.id,
      to: r.activityDeliveryActors.deliveryId,
    }),
    verificationKey: r.one.keyVersions({
      from: r.activityDeliveries.verificationKeyId,
      to: r.keyVersions.id,
    }),
    attempts: r.many.activityDeliveryAttempts({
      from: r.activityDeliveries.id,
      to: r.activityDeliveryAttempts.deliveryId,
    }),
    activity: r.one.activities({
      from: r.activityDeliveries.activityId,
      to: r.activities.id,
    }),
    planDestination: r.one.deliveryPlanDestinations({
      from: r.activityDeliveries.planDestinationId,
      to: r.deliveryPlanDestinations.id,
    }),
  },
  deliveryPlans: {
    activity: r.one.resources({
      from: r.deliveryPlans.activityId,
      to: r.resources.id,
      optional: false,
    }),
    revision: r.one.resourceRevisions({
      from: r.deliveryPlans.revisionId,
      to: r.resourceRevisions.id,
      optional: false,
    }),
    actor: r.one.actors({
      from: r.deliveryPlans.actorId,
      to: r.actors.id,
      optional: false,
    }),
    account: r.one.accounts({
      from: r.deliveryPlans.accountId,
      to: r.accounts.id,
      optional: false,
    }),
    overrides: r.many.deliveryPlanOverrides({
      from: r.deliveryPlans.id,
      to: r.deliveryPlanOverrides.planId,
    }),
    destinations: r.many.deliveryPlanDestinations({
      from: r.deliveryPlans.id,
      to: r.deliveryPlanDestinations.planId,
    }),
    collections: r.many.deliveryPlanCollections({
      from: r.deliveryPlans.id,
      to: r.deliveryPlanCollections.planId,
    }),
    unresolvedTargets: r.many.deliveryPlanUnresolvedTargets({
      from: r.deliveryPlans.id,
      to: r.deliveryPlanUnresolvedTargets.planId,
    }),
    dispatch: r.one.activityDispatches({
      from: r.deliveryPlans.id,
      to: r.activityDispatches.planId,
    }),
  },
  deliveryPlanOverrides: {
    resource: r.one.resources({
      from: r.deliveryPlanOverrides.resourceId,
      to: r.resources.id,
      optional: false,
    }),
  },
  deliveryPlanDestinations: {
    plan: r.one.deliveryPlans({
      from: r.deliveryPlanDestinations.planId,
      to: r.deliveryPlans.id,
      optional: false,
    }),
    recipients: r.many.deliveryPlanRecipients({
      from: r.deliveryPlanDestinations.id,
      to: r.deliveryPlanRecipients.destinationId,
    }),
    deliveries: r.many.activityDeliveries({
      from: r.deliveryPlanDestinations.id,
      to: r.activityDeliveries.planDestinationId,
    }),
  },
  deliveryPlanRecipients: {
    collections: r.many.deliveryPlanRecipientCollections({
      from: [
        r.deliveryPlanRecipients.destinationId,
        r.deliveryPlanRecipients.actorIri,
      ],
      to: [
        r.deliveryPlanRecipientCollections.destinationId,
        r.deliveryPlanRecipientCollections.actorIri,
      ],
    }),
  },
  activityDispatches: {
    plan: r.one.deliveryPlans({
      from: r.activityDispatches.planId,
      to: r.deliveryPlans.id,
      optional: false,
    }),
    activity: r.one.resources({
      from: r.activityDispatches.activityId,
      to: r.resources.id,
      optional: false,
    }),
    account: r.one.accounts({
      from: r.activityDispatches.accountId,
      to: r.accounts.id,
      optional: false,
    }),
  },
  activityDeliveryAttempts: {
    delivery: r.one.activityDeliveries({
      from: r.activityDeliveryAttempts.deliveryId,
      to: r.activityDeliveries.id,
      optional: false,
    }),
  },
  activityDeliveryActors: {
    delivery: r.one.activityDeliveries({
      from: r.activityDeliveryActors.deliveryId,
      to: r.activityDeliveries.id,
      optional: false,
    }),
    actor: r.one.actors({
      from: r.activityDeliveryActors.actorId,
      to: r.actors.id,
      optional: false,
    }),
    collections: r.many.activityDeliveryActorCollections({
      from: [
        r.activityDeliveryActors.deliveryId,
        r.activityDeliveryActors.actorId,
      ],
      to: [
        r.activityDeliveryActorCollections.deliveryId,
        r.activityDeliveryActorCollections.actorId,
      ],
    }),
  },
  activityDeliveryActorCollections: {
    actorLink: r.one.activityDeliveryActors({
      from: [
        r.activityDeliveryActorCollections.deliveryId,
        r.activityDeliveryActorCollections.actorId,
      ],
      to: [
        r.activityDeliveryActors.deliveryId,
        r.activityDeliveryActors.actorId,
      ],
      optional: false,
    }),
  },
  accounts: {
    instances: r.many.instances({
      from: r.accounts.id.through(r.instanceMembers.accountId),
      to: r.instances.id.through(r.instanceMembers.instanceId),
      // Drizzle ORM currently does not support many-to-many relationships with
      // additional filters on the junction table.  So we need to specify
      // filter `accepted IS NOT NULL` everywhere we query for instances of
      // an account (sigh).  See also the below issue:
      // https://github.com/drizzle-team/drizzle-orm/issues/5343
    }),
    instanceMembers: r.many.instanceMembers({
      from: r.accounts.id,
      to: r.instanceMembers.accountId,
      where: {
        accepted: { isNotNull: true },
      },
    }),
    sessions: r.many.sessions({
      from: r.accounts.id,
      to: r.sessions.accountId,
    }),
    loginChallenges: r.many.loginChallenges({
      from: r.accounts.id,
      to: r.loginChallenges.accountId,
    }),
  },
  instanceMembers: {
    account: r.one.accounts({
      from: r.instanceMembers.accountId,
      to: r.accounts.id,
    }),
    instance: r.one.instances({
      from: r.instanceMembers.instanceId,
      to: r.instances.id,
    }),
  },
  instances: {
    activityDeliveries: r.many.activityDeliveries({
      from: r.instances.id,
      to: r.activityDeliveries.instanceId,
    }),
    members: r.many.accounts({
      from: r.instances.id.through(r.instanceMembers.instanceId),
      to: r.accounts.id.through(r.instanceMembers.accountId),
      // Drizzle ORM currently does not support many-to-many relationships with
      // additional filters on the junction table.  So we need to specify
      // filter `accepted IS NOT NULL` everywhere we query for members of
      // an instance (sigh).  See also the below issue:
      // https://github.com/drizzle-team/drizzle-orm/issues/5343
    }),
    instanceMembers: r.many.instanceMembers({
      from: r.instances.id,
      to: r.instanceMembers.instanceId,
      where: {
        accepted: { isNotNull: true },
      },
    }),
    actors: r.many.actors({
      from: r.instances.id,
      to: r.actors.instanceId,
      where: { deleted: { isNull: true } },
    }),
    localInstance: r.one.localInstances({
      from: r.instances.localId,
      to: r.localInstances.id,
    }),
  },
  localInstances: {
    instance: r.one.instances({
      from: r.localInstances.id,
      to: r.instances.localId,
    }),
  },
  sessions: {
    account: r.one.accounts({
      from: r.sessions.accountId,
      to: r.accounts.id,
      optional: false,
    }),
  },
  loginChallenges: {
    account: r.one.accounts({
      from: r.loginChallenges.accountId,
      to: r.accounts.id,
      optional: false,
    }),
  },
  resources: {
    deliveryPlans: r.many.deliveryPlans({
      from: r.resources.id,
      to: r.deliveryPlans.activityId,
    }),
    dispatch: r.one.activityDispatches({
      from: r.resources.id,
      to: r.activityDispatches.activityId,
    }),
    revisions: r.many.resourceRevisions({
      from: r.resources.id,
      to: r.resourceRevisions.resourceId,
    }),
    head: r.one.resourceHeads({
      from: r.resources.id,
      to: r.resourceHeads.resourceId,
    }),
    actor: r.one.actors({
      from: r.resources.id,
      to: r.actors.id,
      optional: true,
    }),
    object: r.one.objects({
      from: r.resources.id,
      to: r.objects.id,
      optional: true,
    }),
    activity: r.one.activities({
      from: r.resources.id,
      to: r.activities.id,
      optional: true,
    }),
    collection: r.one.collections({
      from: r.resources.id,
      to: r.collections.id,
      optional: true,
    }),
    addressedBy: r.many.addressing({
      from: r.resources.id,
      to: r.addressing.targetId,
    }),
  },
  addressing: {
    source: r.one.resources({
      from: r.addressing.sourceId,
      to: r.resources.id,
      optional: false,
    }),
    targetResource: r.one.resources({
      from: r.addressing.targetId,
      to: r.resources.id,
      optional: false,
    }),
  },
  actorCollectionReferences: {
    actor: r.one.actors({
      from: r.actorCollectionReferences.actorId,
      to: r.actors.id,
      optional: false,
    }),
    collection: r.one.collections({
      from: r.actorCollectionReferences.collectionId,
      to: r.collections.id,
      optional: false,
    }),
  },
  collections: {
    resource: r.one.resources({
      from: r.collections.id,
      to: r.resources.id,
      optional: false,
    }),
    ownerActor: r.one.actors({
      from: r.collections.ownerActorId,
      to: r.actors.id,
    }),
    items: r.many.collectionItems({
      from: r.collections.id,
      to: r.collectionItems.collectionId,
    }),
  },
  collectionItems: {
    collection: r.one.collections({
      from: r.collectionItems.collectionId,
      to: r.collections.id,
      optional: false,
    }),
    item: r.one.resources({
      from: r.collectionItems.itemId,
      to: r.resources.id,
      optional: false,
    }),
  },
  activities: {
    resource: r.one.resources({
      from: r.activities.id,
      to: r.resources.id,
      optional: false,
    }),
    actor: r.one.actors({
      from: r.activities.actorId,
      to: r.actors.id,
      optional: false,
    }),
    object: r.one.resources({
      from: r.activities.objectId,
      to: r.resources.id,
    }),
    addressing: r.many.addressing({
      from: r.activities.id,
      to: r.addressing.sourceId,
    }),
    deliveries: r.many.activityDeliveries({
      from: r.activities.id,
      to: r.activityDeliveries.activityId,
    }),
  },
  objects: {
    resource: r.one.resources({
      from: r.objects.id,
      to: r.resources.id,
      optional: false,
    }),
    addressing: r.many.addressing({
      from: r.objects.id,
      to: r.addressing.sourceId,
    }),
    activities: r.many.activities({
      from: r.objects.id,
      to: r.activities.objectId,
    }),
    actor: r.one.actors({
      from: r.objects.actorId,
      to: r.actors.id,
      optional: false,
    }),
  },
  actors: {
    activityDeliveryLinks: r.many.activityDeliveryActors({
      from: r.actors.id,
      to: r.activityDeliveryActors.actorId,
    }),
    collectionReferences: r.many.actorCollectionReferences({
      from: r.actors.id,
      to: r.actorCollectionReferences.actorId,
    }),
    resource: r.one.resources({
      from: r.actors.id,
      to: r.resources.id,
      optional: false,
    }),
    collections: r.many.collections({
      from: r.actors.id,
      to: r.collections.ownerActorId,
    }),
    activities: r.many.activities({
      from: r.actors.id,
      to: r.activities.actorId,
    }),
    objects: r.many.objects({
      from: r.actors.id,
      to: r.objects.actorId,
    }),
    instance: r.one.instances({
      from: r.actors.instanceId,
      to: r.instances.id,
      optional: false,
    }),
    localActor: r.one.localActors({
      from: r.actors.localId,
      to: r.localActors.id,
    }),
  },
  localActors: {
    actor: r.one.actors({ from: r.localActors.id, to: r.actors.localId }),
  },
}));

export default relations;
