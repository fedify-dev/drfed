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

// The pages that link to a resource page read legacy typed rows: the actor
// page lists objects, and the activity log links a delivery to its stored
// `Create`.  The common write stores revisions only, so these objects are
// created as the `createObject` mutation does.

import {
  type LegacyObjectInput,
  createLegacyObject,
  isLocalWriteError,
} from "@drfed/federation/local-write";
import type { Database } from "@drfed/models";
import { PUBLIC_IRI } from "@drfed/models/resource";
import type { Uuid } from "@drfed/models/uuid";

import type { CaseContext, SeededResource } from "../case.mts";

/** A legacy object with its `Create`. */
export interface LegacyNote {
  readonly object: SeededResource;
  readonly create: SeededResource;
}

/**
 * Reads the IRI of a resource.
 * @returns The labelled resource.
 */
async function resourceOf(
  db: Database,
  label: string,
  id: Uuid,
): Promise<SeededResource> {
  const resource = await db.query.resources.findFirst({ where: { id } });
  if (resource == null) throw new Error(`No resource ${id}.`);
  return { label, id, iri: resource.iri };
}

/**
 * Creates a public object of workspace A as the `createObject` mutation
 * does, so that it is listed on the actor page.
 * @returns The object and its `Create`.
 */
export async function createLegacy(
  { db, env, alice }: CaseContext,
  label: string,
  input: Pick<LegacyObjectInput, "type" | "contentHtml" | "name">,
): Promise<LegacyNote> {
  const created = await createLegacyObject(
    env,
    { accountId: alice.member.accountId },
    {
      actorId: alice.actorId,
      summary: null,
      language: null,
      sensitive: false,
      addressing: { to: [PUBLIC_IRI] },
      ...input,
    },
  );
  if (isLocalWriteError(created)) throw new Error(JSON.stringify(created));
  if (created.activityId == null) throw new Error("Missing the Create.");
  return {
    object: await resourceOf(db, label, created.id),
    create: await resourceOf(db, `Create of the ${label}`, created.activityId),
  };
}
