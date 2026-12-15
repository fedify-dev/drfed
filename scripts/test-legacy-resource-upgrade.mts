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

import assert from "node:assert/strict";
import { it } from "node:test";

import createFederation from "@drfed/federation";
import { PUBLIC_IRI, PUBLIC_RESOURCE_ID } from "@drfed/models/resource";
import { loadCurrentResourceRevision } from "@drfed/models/resource-revision";
import { uuidV7 } from "@drfed/models/uuid";
import { MemoryKvStore } from "@fedify/fedify";

import {
  revisionBackends,
  revisionPostgresUrl,
  withRevisionDatabase,
} from "../packages/models/src/resource-revision-fixture.ts";

for (const backend of revisionBackends) {
  it(
    `serves the original Note and Create URLs after migrating ${backend}`,
    { skip: backend === "postgres" && !revisionPostgresUrl },
    async () => {
      await withRevisionDatabase(
        backend,
        async ({ db, query, upgrade }) => {
          const instanceId = uuidV7();
          const actorId = uuidV7();
          const objectId = uuidV7();
          const activityId = uuidV7();
          const outboxId = uuidV7();
          const host = "legacy.example";
          const origin = `https://${host}`;
          const actorIri = `${origin}/users/${actorId}`;
          const outboxIri = `${actorIri}/outbox`;
          const objectIri = `${actorIri}/${objectId}`;
          const activityIri = `${origin}/ap/creates/${activityId}`;
          const content = "<p>Saved before the upgrade.</p>";
          const note = { id: objectIri, type: "Note", content };
          const create = { id: activityIri, type: "Create", object: objectIri };

          // Insert only legacy rows: the revision tables do not exist yet.
          await query(
            "INSERT INTO local_instances (id, slug, expires) VALUES ($1, 'legacy', now() + interval '1 day')",
            [instanceId],
          );
          await query(
            "INSERT INTO instances (id, local_id, host) VALUES ($1, $1, $2)",
            [instanceId, host],
          );
          await query("INSERT INTO local_actors (id) VALUES ($1)", [actorId]);
          await query(
            `INSERT INTO resources (id, iri, kind)
             VALUES ($1, $2, 'actor'), ($3, $4, 'object'),
                    ($5, $6, 'activity'), ($7, $8, 'collection')`,
            [
              actorId,
              actorIri,
              objectId,
              objectIri,
              activityId,
              activityIri,
              outboxId,
              outboxIri,
            ],
          );
          await query(
            `INSERT INTO actors (id, local_id, instance_id, type, username, inbox_url)
             VALUES ($1, $1, $2, 'Person', 'legacy', $3)`,
            [actorId, instanceId, `${actorIri}/inbox`],
          );
          await query(
            `INSERT INTO objects (id, actor_id, type, content_html, document, published)
             VALUES ($1, $2, 'Note', $3, $4::json, now())`,
            [objectId, actorId, content, JSON.stringify(note)],
          );
          await query(
            `INSERT INTO activities (id, actor_id, object_id, type, document, published)
             VALUES ($1, $2, $3, 'Create', $4::json, now())`,
            [activityId, actorId, objectId, JSON.stringify(create)],
          );
          await query("UPDATE objects SET activity_id = $1 WHERE id = $2", [
            activityId,
            objectId,
          ]);
          await query(
            `INSERT INTO addressing (id, source_id, property, position, target_id)
             VALUES ($1, $2, 'to', 0, $3), ($4, $5, 'to', 0, $3)`,
            [uuidV7(), objectId, PUBLIC_RESOURCE_ID, uuidV7(), activityId],
          );
          await query(
            "INSERT INTO collections (id, type, owner_actor_id) VALUES ($1, 'OrderedCollection', $2)",
            [outboxId, actorId],
          );
          await query(
            "INSERT INTO actor_collection_references (actor_id, role, collection_id) VALUES ($1, 'outbox', $2)",
            [actorId, outboxId],
          );
          await query(
            "INSERT INTO collection_items (collection_id, item_id, position) VALUES ($1, $2, 0)",
            [outboxId, activityId],
          );

          await upgrade();
          const federation = await createFederation(db, {
            kv: new MemoryKvStore(),
          });
          const fetch = (iri: string) =>
            federation.fetch(
              new Request(iri, {
                headers: { accept: "application/activity+json" },
              }),
              { contextData: undefined },
            );
          const [objectResponse, activityResponse] = await Promise.all([
            fetch(objectIri),
            fetch(activityIri),
          ]);
          assert.equal(objectResponse.status, 200);
          assert.equal(activityResponse.status, 200);
          const servedNote = await objectResponse.json();
          const servedCreate = await activityResponse.json();
          assert.equal(servedNote.id, objectIri);
          assert.equal(servedNote.type, "Note");
          assert.equal(servedNote.content, content);
          assert.equal(servedNote.to, "as:Public");
          assert.equal(servedCreate.id, activityIri);
          assert.equal(servedCreate.type, "Create");
          assert.equal(servedCreate.object, objectIri);
          assert.equal(servedCreate.to, "as:Public");

          const outboxResponse = await fetch(outboxIri);
          assert.equal(outboxResponse.status, 200);
          const outbox = await outboxResponse.json();
          assert.equal(outbox.id, outboxIri);
          assert.equal(outbox.totalItems, 1);
          assert.equal(outbox.first, `${outboxIri}?cursor=`);

          const pageResponse = await fetch(outbox.first);
          assert.equal(pageResponse.status, 200);
          const page = await pageResponse.json();
          assert.equal(page.partOf, outboxIri);
          assert.deepEqual(page.orderedItems, [servedCreate]);
          assert.equal(page.next, undefined);

          const objectRevision = await loadCurrentResourceRevision(
            db,
            objectId,
          );
          const activityRevision = await loadCurrentResourceRevision(
            db,
            activityId,
          );
          assert.deepEqual(objectRevision?.document, note);
          assert.deepEqual(activityRevision?.document, create);
          assert.equal(objectRevision?.backfilled, true);
          assert.equal(activityRevision?.backfilled, true);
          assert.deepEqual(
            objectRevision.addressing.map(({ iri }) => iri),
            [PUBLIC_IRI],
          );
          assert.deepEqual(
            activityRevision.addressing.map(({ iri }) => iri),
            [PUBLIC_IRI],
          );
        },
        { beforeMigration: "20261026181201_resource_revision_storage" },
      );
    },
  );
}
