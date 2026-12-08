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

import { type Database, type Transaction, schema } from "@drfed/models";
import { type Uuid, validateUuid } from "@drfed/models/uuid";
import { and, eq, gt, inArray, isNotNull, isNull, ne } from "drizzle-orm";

import { instanceUrl } from "../origin.ts";
import {
  type LocalWriteError,
  type WritePrincipal,
  writeError,
} from "./types.ts";

/** A local actor the principal may write as. */
export interface WritingActor {
  readonly id: Uuid;
  readonly iri: string;
  readonly instanceId: Uuid;
  /** The canonical origin of the actor's instance. */
  readonly origin: URL;
}

const actorNotFound = writeError("actor_not_found", "Can't find the actor.");

/**
 * Locks `FOR SHARE` the rows that decide whether the principal may write as
 * an actor whose row is already locked: the principal's membership of the
 * actor's instance and the instance's local row.  A row replaced while the
 * lock waited, deleted and inserted again under the same key, is skipped
 * rather than locked, and a later statement would see the new row unlocked;
 * the decision is therefore made from what this returns.
 * @returns Whether the locked rows let the principal write as the actor.
 */
async function lockPermission(
  tx: Database | Transaction,
  principal: WritePrincipal,
  actorId: Uuid,
): Promise<boolean> {
  const [instance] = await tx
    .select({ expires: schema.localInstances.expires })
    .from(schema.localInstances)
    .innerJoin(
      schema.instances,
      eq(schema.instances.localId, schema.localInstances.id),
    )
    .innerJoin(schema.actors, eq(schema.actors.instanceId, schema.instances.id))
    .where(eq(schema.actors.id, actorId))
    .for("share", { of: schema.localInstances });
  const [membership] = await tx
    .select({ accepted: schema.instanceMembers.accepted })
    .from(schema.instanceMembers)
    .innerJoin(
      schema.actors,
      eq(schema.actors.instanceId, schema.instanceMembers.instanceId),
    )
    .where(
      and(
        eq(schema.actors.id, actorId),
        eq(schema.instanceMembers.accountId, principal.accountId),
      ),
    )
    .for("share", { of: schema.instanceMembers });
  return (
    instance != null &&
    Temporal.Instant.compare(instance.expires, Temporal.Now.instant()) > 0 &&
    membership?.accepted != null
  );
}

/**
 * Finds the local actor the principal may write as: a live local actor of an
 * unexpired local instance the principal is an accepted member of.  Inside a
 * transaction, the actor row is locked first, and permission is read by
 * later statements, so that a membership revoked while this transaction
 * waited for the lock is seen.  The principal's membership and the
 * instance's local row are then locked `FOR SHARE`, and permission is decided
 * by the rows locked, so that a revocation or an expiry change waits until
 * the transaction ends instead of landing before its save.
 * @returns The actor, or why the principal may not write as it.
 */
export async function findWritingActor(
  db: Database | Transaction,
  rootOrigin: URL,
  principal: WritePrincipal,
  actorId: Uuid,
  lock: boolean,
): Promise<WritingActor | LocalWriteError> {
  if (!validateUuid(actorId)) return actorNotFound;
  if (lock) {
    const [locked] = await db
      .select({ id: schema.actors.id })
      .from(schema.actors)
      .where(eq(schema.actors.id, actorId))
      .for("update");
    if (locked == null) return actorNotFound;
    if (!(await lockPermission(db, principal, actorId))) return actorNotFound;
  }
  const [actor] = await db
    .select({
      id: schema.actors.id,
      iri: schema.resources.iri,
      instanceId: schema.instances.id,
      host: schema.instances.host,
    })
    .from(schema.actors)
    .innerJoin(schema.resources, eq(schema.resources.id, schema.actors.id))
    .innerJoin(
      schema.instances,
      eq(schema.actors.instanceId, schema.instances.id),
    )
    .innerJoin(
      schema.localInstances,
      eq(schema.instances.localId, schema.localInstances.id),
    )
    .innerJoin(
      schema.instanceMembers,
      eq(schema.instanceMembers.instanceId, schema.instances.id),
    )
    .where(
      and(
        eq(schema.actors.id, actorId),
        isNotNull(schema.actors.localId),
        isNull(schema.actors.deleted),
        gt(schema.localInstances.expires, Temporal.Now.instant()),
        eq(schema.instanceMembers.accountId, principal.accountId),
        isNotNull(schema.instanceMembers.accepted),
      ),
    )
    .limit(1);
  if (actor == null) return actorNotFound;
  // Stored authorities can outlive the runtime that accepted them.
  const origin = `${rootOrigin.protocol}//${actor.host}`;
  if (!URL.canParse(origin)) {
    return writeError(
      "invalid_instance_host",
      `The instance host ${JSON.stringify(actor.host)} cannot be parsed by ` +
        "this server. Contact the server administrator.",
    );
  }
  return {
    id: actor.id,
    iri: actor.iri,
    instanceId: actor.instanceId,
    origin: instanceUrl(rootOrigin, actor.host, "/"),
  };
}

/**
 * Finds which IRIs name live local actors of an instance.
 * @returns The IRIs among those given that do.
 */
export async function localActorIris(
  db: Database | Transaction,
  instanceId: Uuid,
  iris: readonly string[],
): Promise<ReadonlySet<string>> {
  if (iris.length === 0) return new Set();
  const rows = await db
    .select({ iri: schema.resources.iri })
    .from(schema.actors)
    .innerJoin(schema.resources, eq(schema.resources.id, schema.actors.id))
    .where(
      and(
        inArray(schema.resources.iri, [...iris]),
        eq(schema.actors.instanceId, instanceId),
        isNotNull(schema.actors.localId),
        isNull(schema.actors.deleted),
      ),
    );
  return new Set(rows.map(({ iri }) => iri));
}

/**
 * Finds which IRIs are registered resources of a known kind.  A resource of
 * the `unknown` kind was only registered because a document referred to it,
 * as an addressing or relation target, so it proves nothing about the IRI.
 * @returns The IRIs among those given that are.
 */
export async function registeredIris(
  db: Database | Transaction,
  iris: readonly string[],
): Promise<ReadonlySet<string>> {
  if (iris.length === 0) return new Set();
  const rows = await db
    .select({ iri: schema.resources.iri })
    .from(schema.resources)
    .where(
      and(
        inArray(schema.resources.iri, [...iris]),
        ne(schema.resources.kind, "unknown"),
      ),
    );
  return new Set(rows.map(({ iri }) => iri));
}
