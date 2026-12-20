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
import process from "node:process";
import { describe, it } from "node:test";

import { exceedsParameterLimit } from "@drfed/models/db";
import { PGlite } from "@electric-sql/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";

// This optional service is an isolated author-owned PostgreSQL test fixture.
// oxlint-disable-next-line node/no-process-env
const postgresUrl = process.env.DRFED_TEST_POSTGRES_URL;

// The low 16 bits of the first are past the signed range, which PGlite
// before 0.5.10 read the count with and then answered nothing; the second
// overflowed the stack of Drizzle 1.0.0-beta while it built the query.
const LARGE_PARAMETER_COUNTS = [98_304, 200_000] as const;

interface Session {
  /** Sends a query with the parameters and returns how many arrived. */
  readonly count: (parameters: number) => Promise<number | undefined>;
  readonly close: () => Promise<void>;
}

interface Backend {
  readonly name: string;
  /** The most parameters the driver sends in one query. */
  readonly limit: number;
  readonly skip: boolean;
  readonly open: () => Session;
}

/**
 * Builds a query that counts its parameters, one per element of an array.
 * @returns The query.
 */
const countQuery = (parameters: number): SQL =>
  sql`SELECT array_length(ARRAY[${sql.join(
    Array.from({ length: parameters }, (_, index) => sql`${String(index)}`),
    sql`, `,
  )}]::text[], 1) AS count`;

const backends: readonly Backend[] = [
  {
    name: "PGlite",
    limit: 65_535,
    skip: false,
    open: () => {
      const client = new PGlite();
      const db = drizzlePglite({ client });
      return {
        count: async (parameters) =>
          (await db.execute<{ count: number }>(countQuery(parameters))).rows[0]
            ?.count,
        close: () => client.close(),
      };
    },
  },
  {
    name: "postgres.js",
    limit: 65_533,
    skip: postgresUrl == null,
    open: () => {
      const client = postgres(postgresUrl!, {
        max: 1,
        onnotice: () => undefined,
      });
      const db = drizzlePostgres({ client });
      return {
        count: async (parameters) =>
          (await db.execute<{ count: number }>(countQuery(parameters)))[0]
            ?.count,
        close: () => client.end(),
      };
    },
  },
];

for (const { name, limit, skip, open } of backends) {
  describe(`exceedsParameterLimit() with ${name}`, { skip }, () => {
    it(`binds ${limit} parameters in one query`, async () => {
      const session = open();
      try {
        assert.equal(await session.count(limit), limit);
      } finally {
        await session.close();
      }
    });

    for (const parameters of [limit + 1, ...LARGE_PARAMETER_COUNTS]) {
      it(`refuses ${parameters} parameters and keeps the connection`, async () => {
        const session = open();
        try {
          await assert.rejects(session.count(parameters), (error) => {
            assert.ok(exceedsParameterLimit(error), String(error));
            return true;
          });
          assert.equal(await session.count(1), 1);
        } finally {
          await session.close();
        }
      });
    }
  });
}

it("exceedsParameterLimit() does not take other errors", () => {
  assert.ok(!exceedsParameterLimit(new Error("Max number of parameters")));
  assert.ok(!exceedsParameterLimit({ code: "40P01" }));
  // A protocol violation outside binding is not about parameters.
  assert.ok(
    !exceedsParameterLimit({ code: "08P01", routine: "SocketBackend" }),
  );
  assert.ok(
    exceedsParameterLimit(
      new Error("Failed query", {
        cause: { code: "08P01", routine: "exec_bind_message" },
      }),
    ),
  );
  assert.ok(!exceedsParameterLimit(null));
});
