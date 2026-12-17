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

// Sequential mutations exercise counter updates in the same database.
// oxlint-disable no-await-in-loop

import assert from "node:assert/strict";

import {
  type LocalWriteRequest,
  commitLocalWrite,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import { schema } from "@drfed/models";
import { PUBLIC_IRI } from "@drfed/models/resource";
import {
  listResourceRevisions,
  loadCurrentResourceRevision,
} from "@drfed/models/resource-revision";
import { type Uuid, uuidV7 as uuid } from "@drfed/models/uuid";
import { describe, it } from "@logtape/testing-node/autoload";
import { eq } from "drizzle-orm";

import { withTestHarness } from "./harness.test.ts";
import {
  accountId,
  globalId,
  localActorId,
  localInstanceId,
  remoteActorId,
  seedActors,
  seedAuthenticatedLocalInstance,
  seedLocalActor,
  seedLocalInstance,
  seedObjects,
  seedRemoteActor,
} from "./seed.test.ts";

const fields = `id uuid iri url type actor { uuid } to { iri kind } cc { iri } name summary contentHtml language sensitive published updated created`;
const mutation = `mutation Create($actor: ID!, $contentHtml: String!, $language: String, $type: ObjectType! = Note, $addressing: AddressingInput!) {
  createObject(actor: $actor, contentHtml: $contentHtml, language: $language, type: $type, addressing: $addressing) {
    resultType: __typename
    ... on Object { ${fields} }
    ... on CreateObjectError { errorType: type message }
  }
}`;
const variables = {
  actor: globalId("Actor", localActorId),
  contentHtml: "<p>Hello</p>",
  addressing: { to: [PUBLIC_IRI] },
};
const outboxQuery = `query($actor: ID!) {
  node(id: $actor) {
    ... on Actor {
      outbox {
        declaredTotalItems
        totalCount
        items { edges { node { detail { ... on Activity { type object { detail { ... on Object { uuid } } } } } } } }
      }
    }
  }
}`;
const accept = { accept: "application/activity+json" };

describe("Mutation.createObject", () => {
  for (const member of [true, false]) {
    it(`returns ${member ? "InvalidInstanceHost" : "ActorNotFound"} for an unparseable stored host without changing resources`, async () => {
      await withTestHarness(async ({ db, post }) => {
        const auth = await seedAuthenticatedLocalInstance(db);
        await seedLocalActor(db);
        // A space makes this independent of the runtime's ICU/Punycode rules.
        const host = "bad host.drfed.org";
        await db
          .update(schema.instances)
          .set({ host })
          .where(eq(schema.instances.id, localInstanceId));
        if (!member) await db.delete(schema.instanceMembers);
        const tables = [
          schema.objects,
          schema.activities,
          schema.resources,
          schema.addressing,
          schema.collectionItems,
        ];
        const before = [];
        for (const table of tables) before.push(await db.$count(table));
        const collectionsBefore = await db.select().from(schema.collections);

        const response = await post({ query: mutation, variables }, auth);
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.errors, undefined);
        assert.equal(body.data.createObject.resultType, "CreateObjectError");
        assert.equal(
          body.data.createObject.errorType,
          member ? "InvalidInstanceHost" : "ActorNotFound",
        );
        assert.equal(body.data.createObject.message.includes(host), member);
        const after = [];
        for (const table of tables) after.push(await db.$count(table));
        assert.deepEqual(after, before);
        assert.deepEqual(
          await db.select().from(schema.collections),
          collectionsBefore,
        );
      });
    });
  }

  for (const rootOrigin of [
    "http://drfed.org",
    "http://drfed.localhost:8888",
  ]) {
    it(`preserves the protocol and port of ${rootOrigin} in fetchable resource IRIs`, async () => {
      await withTestHarness(async ({ db, post, federation }) => {
        const origin = new URL(rootOrigin);
        const host = `test-instance.${origin.host}`;
        const base = `${origin.protocol}//${host}`;
        await seedLocalInstance(db, host);
        const auth = await seedAuthenticatedLocalInstance(db);
        await db.insert(schema.localActors).values({ id: localActorId });
        await seedActors(db, {
          id: localActorId,
          localId: localActorId,
          instanceId: localInstanceId,
          type: "Person",
          username: "alice",
          iri: `${base}/users/${localActorId}`,
          inboxUrl: `${base}/users/${localActorId}/inbox`,
        });
        const body = await (
          await post({ query: mutation, variables }, auth)
        ).json();
        assert.equal(body.errors, undefined);
        const object = body.data.createObject;
        assert.equal(object.resultType, "Object");
        const stored = await db.query.objects.findFirst({
          where: { id: object.uuid },
          with: { resource: true },
        });
        const activity = await db.query.activities.findFirst({
          where: { objectId: object.uuid },
          with: { resource: true },
        });
        assert.ok(stored);
        assert.ok(activity);
        assert.equal(stored.activityId, activity.id);
        assert.equal(
          object.iri,
          `${base}/users/${localActorId}/${object.uuid}`,
        );
        assert.equal(stored.resource.iri, object.iri);
        assert.equal(
          activity.resource.iri,
          `${base}/ap/creates/${activity.id}`,
        );
        for (const iri of [stored.resource.iri, activity.resource.iri]) {
          const response = await federation.fetch(
            new Request(iri, { headers: accept }),
            { contextData: undefined },
          );
          assert.equal(response.status, 200);
          assert.equal((await response.json()).id, iri);
        }
      }, new URL(rootOrigin));
    });
  }

  it("creates verbatim HTML, canonicalizes language and resolves every node field", async () => {
    await withTestHarness(async ({ db, post, federation }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const contentHtml = '<p onclick="debug()">Hello</p>';
      const response = await post(
        {
          query: mutation,
          variables: { ...variables, contentHtml, language: "KO-kr" },
        },
        auth,
      );
      const body = await response.json();
      assert.equal(body.errors, undefined);
      const object = body.data.createObject;
      assert.equal(object.resultType, "Object");
      assert.equal(object.type, "Note");
      assert.deepEqual(object.to, [{ iri: PUBLIC_IRI, kind: "collection" }]);
      assert.equal(object.language, "ko-KR");
      assert.equal(object.contentHtml, contentHtml);
      assert.equal(
        object.iri,
        `https://test-instance.drfed.org/users/${localActorId}/${object.uuid}`,
      );
      assert.equal(object.sensitive, false);
      assert.equal(object.url, null);
      assert.deepEqual(object.actor, { uuid: localActorId });
      const row = await db.query.objects.findFirst({
        where: { id: object.uuid },
      });
      assert.equal(row?.contentHtml, contentHtml);
      assert.equal(row?.language, "ko-KR");
      // The GraphQL outbox collection and the ActivityPub outbox must agree
      // on a public Create activity.
      const outbox = await (
        await post({
          query: outboxQuery,
          variables: { actor: variables.actor },
        })
      ).json();
      assert.deepEqual(outbox, {
        data: {
          node: {
            outbox: {
              declaredTotalItems: null,
              totalCount: 1,
              items: {
                edges: [
                  {
                    node: {
                      detail: {
                        type: "Create",
                        object: { detail: { uuid: object.uuid } },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      });
      const served = await federation.fetch(
        new Request(
          `https://test-instance.drfed.org/users/${localActorId}/outbox`,
          { headers: accept },
        ),
        { contextData: undefined },
      );
      assert.equal(served.status, 200);
      assert.equal((await served.json()).totalItems, 1);
      const node = await post({
        query: `query($id: ID!) { node(id: $id) { resultType: __typename ... on Object { ${fields} } } }`,
        variables: { id: object.id },
      });
      assert.deepEqual(await node.json(), { data: { node: object } });
    });
  });
  it("presents public outbox activities newest first in GraphQL and ActivityPub", async () => {
    await withTestHarness(async ({ db, post, federation }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const created: { uuid: string; iri: string }[] = [];
      for (const contentHtml of ["A", "B", "C"]) {
        const body = await (
          await post(
            { query: mutation, variables: { ...variables, contentHtml } },
            auth,
          )
        ).json();
        assert.equal(body.errors, undefined);
        created.push(body.data.createObject);
      }
      const graphql = await (
        await post({
          query: outboxQuery,
          variables: { actor: variables.actor },
        })
      ).json();
      assert.equal(graphql.errors, undefined);
      const ids = graphql.data.node.outbox.items.edges.map(
        (edge: {
          node: { detail: { object: { detail: { uuid: string } } } };
        }) => edge.node.detail.object.detail.uuid,
      );
      const response = await federation.fetch(
        new Request(
          `https://test-instance.drfed.org/users/${localActorId}/outbox?cursor=`,
          { headers: accept },
        ),
        { contextData: undefined },
      );
      assert.equal(response.status, 200);
      const page = await response.json();
      const objects = page.orderedItems.map(
        (item: { object: { id: string } | string }) =>
          typeof item.object === "string" ? item.object : item.object.id,
      );
      const expected = created.toReversed();
      assert.deepEqual(
        ids,
        expected.map((object) => object.uuid),
      );
      assert.deepEqual(
        objects,
        expected.map((object) => object.iri),
      );
      assert.deepEqual(
        objects.map((iri: string) => iri.split("/").at(-1)),
        ids,
      );
    });
  });
  it("keeps deleted-object activity history in GraphQL but not ActivityPub outboxes", async () => {
    await withTestHarness(async ({ db, post, federation }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const created = await (
        await post({ query: mutation, variables }, auth)
      ).json();
      assert.equal(created.errors, undefined);
      const objectId = created.data.createObject.uuid;
      await db
        .update(schema.objects)
        .set({ deleted: Temporal.Now.instant() })
        .where(eq(schema.objects.id, objectId));

      // Keep the stored activity inspectable for debugging even after its
      // object is deleted; the public protocol view applies a stricter policy.
      const outbox = await (
        await post({
          query: outboxQuery,
          variables: { actor: variables.actor },
        })
      ).json();
      assert.deepEqual(outbox, {
        data: {
          node: {
            outbox: {
              declaredTotalItems: null,
              totalCount: 1,
              items: {
                edges: [
                  {
                    node: {
                      detail: { type: "Create", object: { detail: null } },
                    },
                  },
                ],
              },
            },
          },
        },
      });
      const served = await federation.fetch(
        new Request(
          `https://test-instance.drfed.org/users/${localActorId}/outbox`,
          { headers: accept },
        ),
        { contextData: undefined },
      );
      assert.equal(served.status, 200);
      assert.equal((await served.json()).totalItems, 0);
    });
  });
  for (const [input, error] of [
    [{ contentHtml: " \n\t" }, "InvalidContent"],
    [{ language: "not_a_tag" }, "InvalidLanguage"],
    [{ language: "" }, "InvalidLanguage"],
    [
      { language: "en-x-abcdefgh-abcdefgh-abcdefgh-abcdefgh" },
      "InvalidLanguage",
    ],
  ] as const) {
    it(`rejects invalid input ${JSON.stringify(input)}`, async () => {
      await withTestHarness(async ({ db, post }) => {
        const auth = await seedAuthenticatedLocalInstance(db);
        await seedLocalActor(db);
        const body = await (
          await post(
            { query: mutation, variables: { ...variables, ...input } },
            auth,
          )
        ).json();
        assert.equal(body.errors, undefined);
        assert.equal(body.data.createObject.errorType, error);
        assert.equal(await db.$count(schema.objects), 0);
      });
    });
  }
  for (const scenario of [
    "remote",
    "nonmember",
    "pending",
    "expired",
    "deleted",
    "missing",
  ] as const) {
    it(`hides ${scenario} actors`, async () => {
      await withTestHarness(async ({ db, post }) => {
        const auth = await seedAuthenticatedLocalInstance(db);
        await seedLocalActor(db);
        await seedRemoteActor(db);
        if (scenario === "nonmember") await db.delete(schema.instanceMembers);
        if (scenario === "pending") {
          await db.update(schema.instanceMembers).set({ accepted: null });
        }
        if (scenario === "expired") {
          await db
            .update(schema.localInstances)
            .set({ expires: Temporal.Instant.fromEpochMilliseconds(0) });
        }
        if (scenario === "deleted") {
          await db
            .update(schema.actors)
            .set({ deleted: Temporal.Now.instant() })
            .where(eq(schema.actors.id, localActorId));
        }
        const actorId =
          scenario === "remote"
            ? remoteActorId
            : scenario === "missing"
              ? uuid()
              : localActorId;
        const body = await (
          await post(
            {
              query: mutation,
              variables: { ...variables, actor: globalId("Actor", actorId) },
            },
            auth,
          )
        ).json();
        assert.equal(body.errors, undefined);
        assert.equal(body.data.createObject.errorType, "ActorNotFound");
        assert.equal(await db.$count(schema.objects), 0);
      });
    });
  }
  it("refuses a malformed actor ID", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const body = await (
        await post(
          {
            query: mutation,
            variables: { ...variables, actor: globalId("Actor", "bad") },
          },
          auth,
        )
      ).json();
      assert.deepEqual(
        body.errors?.map(({ message }: { message: string }) => message),
        ["Invalid ID."],
      );
      assert.equal(await db.$count(schema.objects), 0);
    });
  });
  for (const text of ["", " \n\t", "  Keep spacing  "]) {
    it(`normalizes optional text ${JSON.stringify(text)}`, async () => {
      await withTestHarness(async ({ db, post }) => {
        const auth = await seedAuthenticatedLocalInstance(db);
        await seedLocalActor(db);
        const query = mutation.replace(
          "type: $type,",
          `name: ${JSON.stringify(text)}, summary: ${JSON.stringify(text)}, type: $type,`,
        );
        const body = await (await post({ query, variables }, auth)).json();
        assert.equal(body.errors, undefined);
        const expected = text.trim() === "" ? null : text;
        assert.equal(body.data.createObject.name, expected);
        assert.equal(body.data.createObject.summary, expected);
        const row = await db.query.objects.findFirst();
        assert.equal(row?.name, expected);
        assert.equal(row?.summary, expected);
      });
    });
  }
  it("requires authentication", async () => {
    await withTestHarness(async ({ post }) => {
      const body = await (await post({ query: mutation, variables })).json();
      assert.ok(body.errors?.length);
    });
  });
  it("creates Articles with optional fields and varied addressing on a suspended actor", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      await db
        .update(schema.actors)
        .set({ suspended: Temporal.Instant.fromEpochMilliseconds(0) })
        .where(eq(schema.actors.id, localActorId));
      for (const addressing of [
        { to: [PUBLIC_IRI] },
        { cc: [PUBLIC_IRI] },
        {},
      ]) {
        const query = mutation.replace(
          "type: $type,",
          'name: "Title", summary: "CW", sensitive: true, type: $type,',
        );
        const body = await (
          await post(
            { query, variables: { ...variables, type: "Article", addressing } },
            auth,
          )
        ).json();
        assert.equal(body.errors, undefined);
        assert.equal(body.data.createObject.type, "Article");

        assert.equal(body.data.createObject.name, "Title");
        assert.equal(body.data.createObject.summary, "CW");
        assert.equal(body.data.createObject.sensitive, true);
      }
      // Every stored Create activity is an outbox member regardless of
      // addressing; only the ActivityPub outbox restricts itself to Public.
      const outbox = await (
        await post({
          query: outboxQuery,
          variables: { actor: variables.actor },
        })
      ).json();
      assert.equal(outbox.errors, undefined);
      assert.equal(outbox.data.node.outbox.declaredTotalItems, null);
      assert.equal(outbox.data.node.outbox.totalCount, 3);
      assert.equal(outbox.data.node.outbox.items.edges.length, 3);
    });
  });
});

describe("Actor.objects", () => {
  it("keeps followers objects publicly readable through GraphQL", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      const id = uuid();
      await seedObjects(db, {
        id,
        actorId: localActorId,
        type: "Note",
        addressing: {
          to: [
            `https://test-instance.drfed.org/users/${localActorId}/followers`,
          ],
        },
        iri: `https://test-instance.drfed.org/users/${localActorId}/${id}`,
        contentHtml: "GraphQL debugging content",
      });
      const query = `query($object: ID!, $actor: ID!) {
        node(id: $object) { ... on Object { uuid contentHtml } }
        nodes(ids: [$object]) { ... on Object { uuid } }
        actor: node(id: $actor) { ... on Actor { objects(first: 1) { totalCount edges { node { uuid } } } } }
      }`;
      const body = await (
        await post({
          query,
          variables: {
            object: globalId("Object", id),
            actor: globalId("Actor", localActorId),
          },
        })
      ).json();
      assert.deepEqual(body, {
        data: {
          node: {
            uuid: id,
            contentHtml: "GraphQL debugging content",
          },
          nodes: [{ uuid: id }],
          actor: {
            objects: { totalCount: 1, edges: [{ node: { uuid: id } }] },
          },
        },
      });
    });
  });

  it("paginates by published time and UUID, excluding deleted and other actors", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      await seedRemoteActor(db);
      const ids = Array.from({ length: 5 }, () => uuid());
      await seedObjects(
        db,
        ids.map((id, index) => ({
          id,
          actorId: index === 4 ? remoteActorId : localActorId,
          type: "Note" as const,
          iri: `https://test.example/${id}`,
          contentHtml: "test",
          published: Temporal.Instant.from(
            index === 0 ? "2027-01-01T00:00:00Z" : "2026-01-01T00:00:00Z",
          ),
          deleted: index === 3 ? Temporal.Now.instant() : null,
        })),
      );
      const query = `query($actor: ID!, $after: String, $before: String, $first: Int, $last: Int) { node(id: $actor) { ... on Actor { objects(first: $first, after: $after, last: $last, before: $before) { totalCount edges { cursor node { uuid } } pageInfo { hasNextPage hasPreviousPage } } } } }`;
      const first = await (
        await post({
          query,
          variables: { actor: globalId("Actor", localActorId), first: 2 },
        })
      ).json();
      assert.equal(first.errors, undefined);
      const connection = first.data.node.objects;
      assert.equal(connection.totalCount, 3);
      assert.deepEqual(
        connection.edges.map(
          (edge: { node: { uuid: string } }) => edge.node.uuid,
        ),
        [ids[0], ids[2]],
      );
      assert.equal(connection.pageInfo.hasNextPage, true);
      const next = await (
        await post({
          query,
          variables: {
            actor: globalId("Actor", localActorId),
            first: 2,
            after: connection.edges[1].cursor,
          },
        })
      ).json();
      assert.equal(next.errors, undefined);
      assert.deepEqual(
        next.data.node.objects.edges.map(
          (edge: { node: { uuid: string } }) => edge.node.uuid,
        ),
        [ids[1]],
      );
      assert.equal(next.data.node.objects.pageInfo.hasNextPage, false);
      const previous = await (
        await post({
          query,
          variables: {
            actor: globalId("Actor", localActorId),
            last: 2,
            before: next.data.node.objects.edges[0].cursor,
          },
        })
      ).json();
      assert.equal(previous.errors, undefined);
      assert.deepEqual(previous.data.node.objects.edges, connection.edges);
    });
  });

  it("lists deleted objects too when the filter includes them", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      const [liveId, deletedId] = [uuid(), uuid()];
      const deleted = Temporal.Instant.from("2026-02-01T00:00:00Z");
      await seedObjects(
        db,
        [liveId, deletedId].map((id, index) => ({
          id,
          actorId: localActorId,
          type: "Note" as const,
          iri: `https://test.example/${id}`,
          contentHtml: "test",
          published: Temporal.Instant.from(
            index === 0 ? "2026-01-02T00:00:00Z" : "2026-01-01T00:00:00Z",
          ),
          deleted: id === deletedId ? deleted : null,
        })),
      );
      const query = `query($actor: ID!, $filter: ActorObjectFilter) {
        node(id: $actor) { ... on Actor {
          objects(first: 10, filter: $filter) {
            totalCount edges { node { uuid deleted } }
          }
        } }
      }`;
      const list = async (filter: unknown) =>
        await (
          await post({
            query,
            variables: { actor: globalId("Actor", localActorId), filter },
          })
        ).json();
      const live = { node: { uuid: liveId, deleted: null } };
      for (const filter of [null, {}, { includeDeleted: false }]) {
        assert.deepEqual(await list(filter), {
          data: { node: { objects: { totalCount: 1, edges: [live] } } },
        });
      }
      assert.deepEqual(await list({ includeDeleted: true }), {
        data: {
          node: {
            objects: {
              totalCount: 2,
              edges: [
                live,
                {
                  node: {
                    uuid: deletedId,
                    deleted: "2026-02-01T00:00:00Z",
                  },
                },
              ],
            },
          },
        },
      });
    });
  });
});

describe("Query.node", () => {
  it("hides deleted objects from node and nodes while keeping live ones", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      const liveId = uuid();
      const deletedId = uuid();
      await seedObjects(
        db,
        [liveId, deletedId].map((id) => ({
          id,
          actorId: localActorId,
          type: "Note" as const,
          iri: `https://test-instance.drfed.org/users/${localActorId}/${id}`,
          contentHtml: "test",
          deleted: id === deletedId ? Temporal.Now.instant() : null,
        })),
      );
      const query = `query($live: ID!, $deleted: ID!) {
        live: node(id: $live) { ... on Object { uuid actor { uuid } } }
        deleted: node(id: $deleted) { ... on Object { uuid actor { uuid } } }
        nodes(ids: [$live, $deleted]) { ... on Object { uuid } }
      }`;
      const body = await (
        await post({
          query,
          variables: {
            live: globalId("Object", liveId),
            deleted: globalId("Object", deletedId),
          },
        })
      ).json();
      assert.deepEqual(body, {
        data: {
          live: { uuid: liveId, actor: { uuid: localActorId } },
          deleted: null,
          nodes: [{ uuid: liveId }, null],
        },
      });
    });
  });
});

// Regression test for
// https://github.com/fedify-dev/drfed/pull/73#discussion_r4005163244:
// Preserve microseconds through the database, GraphQL scalar and cursor.
describe("Actor.objects cursor precision", () => {
  it("returns every object whose published time carries microseconds", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      const ids = Array.from({ length: 3 }, () => uuid());
      await seedObjects(
        db,
        ids.map((id) => ({
          id,
          actorId: localActorId,
          type: "Note" as const,
          iri: `https://test-instance.drfed.org/users/${localActorId}/${id}`,
          contentHtml: "test",
          published: Temporal.Instant.from("2026-09-14T12:00:00.123456Z"),
        })),
      );
      const query = `query($actor: ID!, $after: String) { node(id: $actor) { ... on Actor { objects(first: 1, after: $after) { edges { cursor node { uuid published } } pageInfo { hasNextPage } } } } }`;
      const seen: string[] = [];
      let after: string | null = null;
      let hasNextPage = true;
      for (let page = 0; hasNextPage && page <= ids.length; page += 1) {
        const body = await (
          await post({
            query,
            variables: { actor: globalId("Actor", localActorId), after },
          })
        ).json();
        assert.equal(body.errors, undefined);
        const connection = body.data.node.objects;
        assert.equal(connection.edges.length, 1);
        assert.equal(
          connection.edges[0].node.published,
          "2026-09-14T12:00:00.123456Z",
        );
        seen.push(
          ...connection.edges.map(
            (edge: { node: { uuid: string } }) => edge.node.uuid,
          ),
        );
        ({ hasNextPage } = connection.pageInfo);
        ({ cursor: after } = connection.edges.at(-1));
      }
      assert.deepEqual(seen, [...ids].sort().reverse());
      assert.equal(hasNextPage, false);
    });
  });
});

// Regression test for
// https://github.com/fedify-dev/drfed/pull/73#discussion_r4005163257:
// `filterDeleted` only inspects the node's own `deleted` column, so objects of
// a soft-deleted actor still resolve and `Object.actor` returns that actor.
describe("Query.node with a deleted actor", () => {
  it("hides the objects of a deleted actor from node, nodes, and Object.actor", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      await seedRemoteActor(db);
      const hiddenId = uuid();
      const liveId = uuid();
      await seedObjects(
        db,
        [hiddenId, liveId].map((id) => ({
          id,
          actorId: id === hiddenId ? localActorId : remoteActorId,
          type: "Note" as const,
          iri: `https://test.example/${id}`,
          contentHtml: "test",
        })),
      );
      await db
        .update(schema.actors)
        .set({ deleted: Temporal.Now.instant() })
        .where(eq(schema.actors.id, localActorId));
      const query = `query($hidden: ID!, $live: ID!) {
        hidden: node(id: $hidden) { ... on Object { uuid actor { uuid } } }
        live: node(id: $live) { ... on Object { uuid actor { uuid } } }
        nodes(ids: [$hidden, $live]) { ... on Object { uuid } }
      }`;
      const body = await (
        await post({
          query,
          variables: {
            hidden: globalId("Object", hiddenId),
            live: globalId("Object", liveId),
          },
        })
      ).json();
      assert.deepEqual(body, {
        data: {
          hidden: null,
          live: { uuid: liveId, actor: { uuid: remoteActorId } },
          nodes: [null, { uuid: liveId }],
        },
      });
    });
  });
});

describe("explicit addressing and persisted activities", () => {
  it("preserves exact IRI order, duplicates, all properties and JSON-LD snapshots", async () => {
    await withTestHarness(async ({ db, post, federation }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const unknown = "https://REMOTE.example:443/a/../target";
      const blind = "https://remote.example/blind";
      const addressing = {
        to: [unknown, PUBLIC_IRI, unknown],
        cc: [unknown],
        bto: [blind],
        bcc: [blind],
        audience: [unknown, unknown],
      };
      const query = mutation.replace(
        "... on Object {",
        "... on Object { document bto { iri } bcc { iri } audience { iri } activities(first: 1, type: Create) { edges { node { id iri document type actor { uuid } object { iri kind detail { ... on Object { contentHtml } } } to { iri } bto { iri } } } }",
      );
      const create = async () => {
        const body = await (
          await post({ query, variables: { ...variables, addressing } }, auth)
        ).json();
        assert.equal(body.errors, undefined);
        return body.data.createObject;
      };
      const object = await create();
      await create();
      assert.deepEqual(
        object.to.map((r: { iri: string }) => r.iri),
        addressing.to,
      );
      assert.equal(object.to[0].kind, "unknown");
      assert.deepEqual(
        object.audience.map((r: { iri: string }) => r.iri),
        addressing.audience,
      );
      assert.deepEqual(object.bto, [{ iri: blind }]);
      assert.deepEqual(object.bcc, object.bto);
      assert.equal(object.activities.edges[0].node.type, "Create");
      assert.equal(object.activities.edges[0].node.object.iri, object.iri);
      assert.equal(object.activities.edges[0].node.object.kind, "object");
      assert.equal(
        object.activities.edges[0].node.object.detail.contentHtml,
        variables.contentHtml,
      );
      assert.deepEqual(object.activities.edges[0].node.actor, {
        uuid: localActorId,
      });
      for (const document of [
        object.document,
        object.activities.edges[0].node.document,
      ]) {
        for (const [property, values] of Object.entries(addressing)) {
          assert.deepEqual(document[property], values);
        }
      }
      assert.equal(
        await db.$count(schema.resources, eq(schema.resources.iri, unknown)),
        1,
      );
      const activity = await db.query.activities.findFirst({
        where: { objectId: object.uuid },
        with: { resource: true },
      });
      assert.ok(activity);
      assert.notEqual(activity.id, object.uuid);
      assert.ok(activity.resource.iri.endsWith(`/ap/creates/${activity.id}`));
      const stored = await db.query.objects.findFirst({
        where: { id: object.uuid },
      });
      assert.deepEqual(stored?.document, object.document);
      for (const [resourceId, document] of [
        [object.uuid, object.document],
        [activity.id, activity.document],
      ] as const) {
        const revision = await loadCurrentResourceRevision(db, resourceId);
        assert.equal(revision?.kind, "snapshot");
        assert.equal(revision?.capture, "local");
        assert.equal(revision?.backfilled, false);
        // Legacy creation keeps the legacy capture's metadata.
        assert.equal(revision?.sequence, 1);
        assert.equal(revision?.projection, "partial");
        assert.deepEqual(revision?.relations, []);
        assert.deepEqual(revision?.document, document);
        for (const [property, values] of Object.entries(addressing)) {
          assert.deepEqual(
            revision?.addressing
              .filter((row) => row.property === property)
              .map((row) => row.iri),
            values,
          );
        }
      }
      assert.deepEqual(
        activity.document,
        object.activities.edges[0].node.document,
      );
      for (const iri of [object.iri, activity.resource.iri]) {
        const response = await federation.fetch(
          new Request(iri, {
            headers: { accept: "application/activity+json" },
          }),
          { contextData: undefined },
        );
        assert.equal(response.status, 200);
        const document = await response.json();
        assert.equal(document.bto, undefined);
        assert.equal(document.bcc, undefined);
        assert.equal(document.id, iri);
      }
    });
  });
  it("accepts empty addressing but requires the input argument", async () => {
    await withTestHarness(async ({ db, post, federation }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const missing = await (
        await post(
          {
            query: mutation,
            variables: {
              actor: variables.actor,
              contentHtml: variables.contentHtml,
            },
          },
          auth,
        )
      ).json();
      assert.ok(missing.errors?.length);
      const body = await (
        await post(
          { query: mutation, variables: { ...variables, addressing: {} } },
          auth,
        )
      ).json();
      assert.equal(body.errors, undefined);
      assert.deepEqual(body.data.createObject.to, []);
      assert.equal(await db.$count(schema.addressing), 0);
      assert.equal(await db.$count(schema.activities), 1);
      const response = await federation.fetch(
        new Request(body.data.createObject.iri, {
          headers: { accept: "application/activity+json" },
        }),
        { contextData: undefined },
      );
      assert.equal(response.status, 404);
    });
  });
  it("computes different expected classifications for followers only in cc", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const body = await (
        await post(
          {
            query: mutation.replace(
              "... on Object {",
              "... on Object { activities(first: 1, type: Create) { edges { node { expectedClassifications { implementation version classification reason } } } }",
            ),
            variables: {
              ...variables,
              addressing: {
                cc: [
                  `https://test-instance.drfed.org/users/${localActorId}/followers`,
                ],
              },
            },
          },
          auth,
        )
      ).json();
      assert.equal(body.errors, undefined);
      const results =
        body.data.createObject.activities.edges[0].node.expectedClassifications;
      assert.deepEqual(
        results.map((r: { implementation: string; classification: string }) => [
          r.implementation,
          r.classification,
        ]),
        [
          ["MASTODON", "direct"],
          ["MISSKEY", "followers"],
        ],
      );
      for (const result of results) {
        assert.match(result.version, /^[0-9a-f]{40}$/u);
        assert.match(result.reason, /Expected/u);
      }
    });
  });
});

describe("objects created by createObject", () => {
  it("can be edited and deleted through the common write, keeping their Create", async () => {
    await withTestHarness(async ({ db, post, federation }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const response = await post(
        {
          query: mutation,
          variables: { ...variables, language: "en" },
        },
        auth,
      );
      const created = (await response.json()).data.createObject;
      assert.equal(created.resultType, "Object");
      const env = {
        db,
        federation,
        rootOrigin: new URL("https://drfed.org"),
        previewKey: await crypto.subtle.generateKey(
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign", "verify"],
        ),
      };
      const principal = { accountId: accountId as Uuid };
      const run = async (request: LocalWriteRequest) => {
        const preview = await previewLocalWrite(env, principal, request);
        assert.ok(preview.ok, JSON.stringify(!preview.ok && preview.error));
        const outcome = await commitLocalWrite(env, principal, request, {
          previewToken: preview.preview.token,
          reserveDispatch: () => Promise.resolve(),
        });
        assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
        return outcome.result;
      };
      const head = await loadCurrentResourceRevision(db, created.uuid);
      assert.ok(head?.document != null);
      const document = head.document as Record<string, unknown>;
      await run({
        operation: "edit",
        actorId: localActorId,
        objectId: created.uuid,
        expectedRevisionId: head.id,
        document: {
          ...document,
          content: "<p>Edited</p>",
          contentMap: { en: "<p>Edited</p>" },
        } as never,
      });
      const fetched = await federation.fetch(
        new Request(created.iri, { headers: accept }),
        { contextData: undefined },
      );
      assert.equal((await fetched.json()).content, "<p>Edited</p>");
      const activity = await db.query.activities.findFirst({
        where: { objectId: created.uuid },
      });
      assert.ok(activity != null);
      assert.equal((await listResourceRevisions(db, activity.id)).length, 1);
      const edited = await loadCurrentResourceRevision(db, created.uuid);
      assert.ok(edited != null);
      await run({
        operation: "delete",
        actorId: localActorId,
        objectId: created.uuid,
        expectedRevisionId: edited.id,
      });
      const gone = await federation.fetch(
        new Request(created.iri, { headers: accept }),
        { contextData: undefined },
      );
      assert.equal(gone.status, 410);
    });
  });
});
