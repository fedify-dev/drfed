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

// Keep dependent database writes and observations sequential.
// oxlint-disable no-await-in-loop

import assert from "node:assert/strict";

import {
  type CreateRequest,
  type LocalWriteEnvironment,
  commitLocalWrite,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import {
  loadActivitySnapshot,
  parseVocab,
  publicDocument,
} from "@drfed/federation/serving";
import { createYogaServer } from "@drfed/graphql";
import { schema } from "@drfed/models";
import { validateDocument } from "@drfed/models/document";
import { PUBLIC_IRI } from "@drfed/models/resource";
import type { Uuid } from "@drfed/models/uuid";
import * as vocabulary from "@fedify/vocab";
import { describe, it } from "@logtape/testing-node/autoload";
import { eq } from "drizzle-orm";

import { withTestHarness } from "./harness.test.ts";
import {
  accountId,
  globalId,
  localActorId,
  remoteActorId,
  seedAuthenticatedLocalInstance,
  seedLocalActor,
  seedRemoteActor,
} from "./seed.test.ts";

describe("createYogaServer()", () => {
  it("does not mutate the federation instance", async () => {
    await withTestHarness(({ db, mailer, federation }) => {
      assert.doesNotThrow(() =>
        createYogaServer(db, federation, {
          mailer,
          loginOrigins: new Set(["https://drfed.test"]),
          rootOrigin: new URL("https://drfed.test"),
        }),
      );
    });
  });
});

const actorIri = `https://test-instance.drfed.org/users/${localActorId}`;
const accept = { accept: "application/activity+json" };

describe("Published Activity Vocabulary documents", () => {
  it("reads each saved type through GraphQL, its ActivityPub route, and the outbox", async () => {
    const as = "https://www.w3.org/ns/activitystreams";
    const types = Object.values(vocabulary)
      .filter(
        (value): value is typeof vocabulary.Activity =>
          value === vocabulary.Activity ||
          (typeof value === "function" &&
            value.prototype instanceof vocabulary.Activity),
      )
      .map(({ typeId }) => typeId.href)
      .filter(
        (type) =>
          type.startsWith(`${as}#`) &&
          validateDocument({ "@context": as, type }).complete,
      )
      .toSorted();
    assert.equal(types.length, 30);
    await withTestHarness(async ({ db, federation, post }) => {
      const auth = await seedAuthenticatedLocalInstance(db);
      await seedLocalActor(db);
      const principal = { accountId: accountId as Uuid };
      const env: LocalWriteEnvironment = {
        db,
        federation,
        rootOrigin: new URL("https://drfed.org"),
        previewKey: await crypto.subtle.generateKey(
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign", "verify"],
        ),
      };
      const ctx = federation.createContext(new URL(actorIri), undefined);
      const fetchActivityPub = (iri: string) =>
        federation.fetch(new Request(iri, { headers: accept }), {
          contextData: undefined,
        });
      const fetchJson = async (iri: string) => {
        const response = await fetchActivityPub(iri);
        assert.equal(response.status, 200, iri);
        return await response.json();
      };
      const extension = { ordered: [2, 1, 2], enabled: false, empty: null };
      const iris: string[] = [];
      for (const typeIri of types) {
        const type = typeIri.slice(as.length + 1);
        const draft = {
          "@context": [as, { test: "https://example.test/vocab#" }],
          type,
          to: [PUBLIC_IRI],
          bto: ["https://remote.example/users/blind"],
          "test:extension": structuredClone(extension),
        };
        const request: CreateRequest = {
          operation: "create",
          actorId: localActorId,
          document: draft,
          resources: [{ path: [], kind: "activity" }],
          publish: true,
        };
        const preview = await previewLocalWrite(env, principal, request);
        assert.ok(preview.ok, type);
        const committed = await commitLocalWrite(env, principal, request, {
          previewToken: preview.preview.token,
          // The test exercises publication, not network delivery.
          reserveDispatch: () => Promise.resolve(),
        });
        assert.ok(committed.ok, type);
        const [saved] = committed.result.resources;
        assert.ok(saved != null, type);

        const route = type === "Create" ? "creates" : "activities";
        assert.ok(
          saved.iri.startsWith(`${new URL(actorIri).origin}/ap/${route}/`),
          type,
        );
        const stored = await loadActivitySnapshot(db, saved.id);
        assert.equal(stored?.revisionId, saved.revisionId, type);
        const { published } = saved.document;
        assert.equal(typeof published, "string", type);
        const expected = {
          ...draft,
          id: saved.iri,
          actor: actorIri,
          published,
        };
        assert.deepEqual(stored?.document, expected, type);

        const graphql = await post(
          {
            query: `query($id: ID!) { node(id: $id) { ... on Resource {
              iri kind
              currentRevision { kind document root { type iri extensions { key value } } }
            } } }`,
            variables: { id: globalId("Resource", saved.id) },
          },
          auth,
        );
        assert.deepEqual(
          await graphql.json(),
          {
            data: {
              node: {
                iri: saved.iri,
                kind: "activity",
                currentRevision: {
                  kind: "snapshot",
                  document: expected,
                  root: {
                    type: typeIri,
                    iri: saved.iri,
                    extensions: [{ key: "test:extension", value: extension }],
                  },
                },
              },
            },
          },
          type,
        );

        const { bto: _, ...expectedPublic } = expected;
        assert.deepEqual(await fetchJson(saved.iri), expectedPublic, type);
        const wrongRoute = route === "creates" ? "activities" : "creates";
        const wrongIri = saved.iri.replace(
          `/ap/${route}/`,
          `/ap/${wrongRoute}/`,
        );
        assert.equal((await fetchActivityPub(wrongIri)).status, 404, type);
        const served = publicDocument(saved.document);
        assert.deepEqual(served, expectedPublic, type);
        assert.ok(served != null, type);
        const vocab = await parseVocab(ctx, served);
        assert.equal(vocabulary.getTypeId(vocab).href, typeIri);
        assert.deepEqual(await vocab.toJsonLd(ctx), expectedPublic, type);
        iris.push(saved.iri);
      }
      const outbox = `${actorIri}/outbox`;
      assert.equal((await fetchJson(outbox)).totalItems, types.length);
      const first = await fetchJson(`${outbox}?cursor=`);
      assert.equal(typeof first.next, "string");
      const last = await fetchJson(first.next);
      assert.equal(last.next, undefined);
      const ids = (items: { id: string }[]) => items.map(({ id }) => id);
      assert.deepEqual(
        [...ids(first.orderedItems), ...ids(last.orderedItems)],
        iris.toReversed(),
      );
    });
  });
});

const createMutation = `mutation Create($actor: ID!, $addressing: AddressingInput!) {
  createObject(actor: $actor, contentHtml: "<p>Hello</p>", addressing: $addressing) {
    ... on Object { uuid }
    ... on CreateObjectError { errorType: type message }
  }
}`;

// Regression tests for
// https://github.com/fedify-dev/drfed/pull/73#discussion_r4005163252:
// The outbox counter must match its page predicate rather than a stored count.
describe("ActivityPub outbox totalItems", () => {
  for (const scenario of ["followers", "deleted"] as const) {
    it(`does not count ${scenario} objects that outbox pages never return`, async () => {
      await withTestHarness(async ({ db, federation, post }) => {
        const auth = await seedAuthenticatedLocalInstance(db);
        await seedLocalActor(db);
        const body = await (
          await post(
            {
              query: createMutation,
              variables: {
                actor: globalId("Actor", localActorId),
                addressing:
                  scenario === "followers"
                    ? { to: [`${actorIri}/followers`] }
                    : { to: [PUBLIC_IRI] },
              },
            },
            auth,
          )
        ).json();
        assert.equal(body.errors, undefined);
        assert.equal(body.data.createObject.errorType, undefined);
        if (scenario === "deleted") {
          await db
            .update(schema.objects)
            .set({ deleted: Temporal.Now.instant() })
            .where(eq(schema.objects.id, body.data.createObject.uuid));
        }
        const fetchJson = async (iri: string) => {
          const response = await federation.fetch(
            new Request(iri, { headers: accept }),
            { contextData: undefined },
          );
          assert.equal(response.status, 200);
          return await response.json();
        };
        const page = await fetchJson(`${actorIri}/outbox?cursor=`);
        assert.deepEqual(page.orderedItems ?? [], []);
        const collection = await fetchJson(`${actorIri}/outbox`);
        assert.equal(collection.totalItems, 0);
      });
    });
  }
});

describe("stored collection membership", () => {
  it("reads collection_items for GraphQL items", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedLocalActor(db);
      await seedRemoteActor(db);
      const reference = await db.query.actorCollectionReferences.findFirst({
        where: { actorId: localActorId, role: "followers" },
      });
      assert.ok(reference);
      await db.insert(schema.collectionItems).values({
        collectionId: reference.collectionId,
        itemId: remoteActorId,
        position: 0,
      });
      const body = await (
        await post({
          query: `query($id: ID!) { node(id: $id) { ... on Actor { followers { resource { kind } totalCount items(first: 1) { edges { cursor node { kind iri detail { ... on Actor { username } } } } pageInfo { hasNextPage } } } } } }`,
          variables: { id: globalId("Actor", localActorId) },
        })
      ).json();
      assert.equal(body.errors, undefined);
      assert.equal(body.data.node.followers.totalCount, 1);
      assert.deepEqual(body.data.node.followers.items.edges[0].node, {
        kind: "actor",
        iri: "https://remote.example.com/users/bob",
        detail: { username: "bob" },
      });
    });
  });
});
