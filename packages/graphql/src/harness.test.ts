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
import createFederation from "@drfed/federation";
import { type YogaServerOptions, createYogaServer } from "@drfed/graphql";
import type { ServerContext, UserContext } from "@drfed/graphql/builder";
import { type Database, migrate, relations, schema } from "@drfed/models";
import { PGlite } from "@electric-sql/pglite";
import {
  type Federation,
  type FederationOptions,
  MemoryKvStore,
} from "@fedify/fedify";
import { getLogger } from "@logtape/logtape";
import { MockTransport } from "@upyo/mock";
import { drizzle } from "drizzle-orm/pglite";
import type { YogaServerInstance } from "graphql-yoga";

const logger = getLogger(["drfed", "graphql", "test"]);

const testEndpoint = "https://drfed.test/graphql";

let databaseSnapshot: Promise<Blob> | undefined;

async function createDatabaseSnapshot(): Promise<Blob> {
  const client = new PGlite();
  try {
    await client.waitReady;
    await migrate({ credentials: { driver: "pglite", client } });
    return await client.dumpDataDir("none");
  } finally {
    await client.close();
  }
}

function getDatabaseSnapshot(): Promise<Blob> {
  databaseSnapshot ??= createDatabaseSnapshot();
  return databaseSnapshot;
}

/**
 * The `fetch()` function exposed by the test Yoga server.
 */
export type TestFetch = YogaServerInstance<ServerContext, UserContext>["fetch"];

/**
 * A JSON GraphQL request body for {@link TestHarness.post}.
 */
export interface RequestBody {
  /**
   * The GraphQL operation source text.
   */
  readonly query: string;

  /**
   * Variables for the GraphQL operation.
   */
  readonly variables?: Readonly<Record<string, unknown>>;

  /**
   * The operation name to execute when `query` contains multiple operations.
   */
  readonly operationName?: string;
}

/**
 * Utilities for testing the GraphQL server against a temporary database.
 */
export interface TestHarness {
  /**
   * The migrated temporary database.
   */
  readonly db: Database;

  /**
   * The temporary mailer.
   */
  readonly mailer: MockTransport;

  /**
   * The federation instance the Yoga server was created with.
   */
  readonly federation: Federation<unknown>;

  /**
   * The test server's `fetch()` function, bound to the Yoga server instance.
   */
  readonly fetch: TestFetch;

  /**
   * The Yoga server instance under test.
   */
  readonly yoga: YogaServerInstance<ServerContext, UserContext>;

  /**
   * Sends a JSON `POST` request to the test server's GraphQL endpoint.
   *
   * @param body The GraphQL request body.
   * @param init Additional request options.
   * @returns The HTTP response returned by the Yoga server.
   */
  post(body: RequestBody, init?: RequestInit): Promise<Response>;
}

/**
 * Runs a callback with a fresh in-memory PGlite database.
 *
 * Each database is restored from a lazily cached, migrated snapshot, so every
 * table in the current `@drfed/models` schema is available.  The underlying
 * PGlite client is closed after the callback resolves or rejects.
 *
 * @example
 * ```ts
 * import assert from "node:assert/strict";
 * import { it } from "node:test";
 *
 * import { schema } from "@drfed/models";
 *
 * import { withTemporaryDatabase } from "./harness.test.ts";
 *
 * it("queries accounts", async () => {
 *   await withTemporaryDatabase(async (db) => {
 *     const accounts = await db.select().from(schema.accounts);
 *     assert.deepEqual(accounts, []);
 *   });
 * });
 * ```
 *
 * @param callback A function that receives the migrated database.
 * @returns The callback's resolved value.
 */
export async function withTemporaryDatabase<T>(
  // oxlint-disable-next-line promise/prefer-await-to-callbacks
  callback: (db: Database) => Promise<T> | T,
): Promise<Awaited<T>> {
  const client = new PGlite({ loadDataDir: await getDatabaseSnapshot() });
  try {
    await client.waitReady;
    const db: Database = drizzle({ client, relations, schema });
    // oxlint-disable-next-line promise/prefer-await-to-callbacks
    return await callback(db);
  } finally {
    await client.close();
  }
}

/**
 * Runs a callback with a Yoga server backed by a temporary database.
 *
 * The harness exposes the migrated database for seeding, the Yoga server for
 * lower-level tests, and `post()` for JSON requests.
 *
 * @example
 * ```ts
 * import assert from "node:assert/strict";
 * import { it } from "node:test";
 *
 * import { withTestHarness } from "./harness.test.ts";
 *
 * it("queries the schema", async () => {
 *   await withTestHarness(async ({ post }) => {
 *     const response = await post({ query: "{ __typename }" });
 *
 *     assert.equal(response.status, 200);
 *     assert.deepEqual(await response.json(), {
 *       data: { __typename: "Query" },
 *     });
 *   });
 * });
 * ```
 *
 * @param callback A function that receives the test harness.
 * @param rootOrigin The deployment's root origin.  Defaults to
 *                   `https://drfed.org`; pass one carrying a port to exercise
 *                   a development-style deployment.
 * @param emailFrom The address login mail is sent from.  Left unset by
 *                  default, so that the derived one is exercised.
 * @param options The queue and authenticated document loader of the
 *                federation, and the shutdown signal and operation tracker
 *                of the Yoga server.
 * @returns The callback's resolved value.
 */
export async function withTestHarness<T>(
  // oxlint-disable-next-line promise/prefer-await-to-callbacks
  callback: (harness: TestHarness) => Promise<T> | T,
  rootOrigin: URL = new URL("https://drfed.org"),
  loginOrigins: ReadonlySet<string> = new Set(["https://drfed.test"]),
  emailFrom?: string,
  options: Pick<
    FederationOptions<unknown>,
    "queue" | "manuallyStartQueue" | "authenticatedDocumentLoaderFactory"
  > &
    Pick<YogaServerOptions, "shutdownSignal" | "trackOperation"> = {},
): Promise<Awaited<T>> {
  return await withTemporaryDatabase(async (db) => {
    const mailer = new MockTransport();
    const { shutdownSignal, trackOperation, ...federationOptions } = options;
    const federation = await createFederation(db, {
      kv: new MemoryKvStore(),
      ...federationOptions,
    });
    const yoga = createYogaServer(db, federation, {
      mailer,
      rootOrigin,
      loginOrigins,
      emailFrom,
      shutdownSignal,
      trackOperation,
    });
    const fetch: TestFetch = yoga.fetch.bind(yoga);

    const harness: TestHarness = {
      db,
      mailer,
      federation,
      fetch,
      yoga,
      async post(body, init) {
        const headers = new Headers(init?.headers);
        if (!headers.has("content-type")) {
          headers.set("content-type", "application/json");
        }
        const response = await fetch(testEndpoint, {
          ...init,
          body: JSON.stringify(body),
          headers,
          method: "POST",
        });
        if (!response.ok) {
          logger.error(
            "GraphQL request failed with status {response.status} {response.statusText}:\n{body}",
            { response, body: await response.text() },
          );
        }
        return response;
      },
    };

    // oxlint-disable-next-line promise/prefer-await-to-callbacks
    return await callback(harness);
  });
}
