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
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";

import { PGlite } from "@electric-sql/pglite";

import { CASES } from "./cases/index.mts";

const execFileAsync = promisify(execFile);
const MAIN = join(import.meta.dirname, "main.mts");

/**
 * Runs the seed command against a data directory, as `mise run seed` does.
 * @returns The command's output.
 */
async function seed(
  dataPath: string,
): Promise<{ stdout: string; stderr: string }> {
  return await execFileAsync(process.execPath, [MAIN], {
    env: { ...process.env, usage_data_path: dataPath },
    maxBuffer: 64 * 1024 * 1024,
  });
}

describe("seed", () => {
  let directory = "";
  let dataPath = "";
  let report = "";

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), "drfed-seed-"));
    dataPath = join(directory, "store");
    ({ stdout: report } = await seed(dataPath));
  });

  after(async () => {
    if (directory !== "") await rm(directory, { recursive: true, force: true });
  });

  it("reports every case without GraphQL errors", () => {
    for (const { key } of CASES) assert.ok(report.includes(`(${key})`), key);
    assert.doesNotMatch(report, /errors:/u);
  });

  it("records an expansion with every revision", async () => {
    const client = new PGlite(dataPath);
    try {
      const { rows } = await client.query<{ total: number; expanded: number }>(
        `SELECT count(*)::int AS total, count(e.revision_id)::int AS expanded
           FROM resource_revisions r
           LEFT JOIN revision_expansions e ON e.revision_id = r.id`,
      );
      const [counts] = rows;
      assert.ok(counts != null && counts.total > 0);
      assert.equal(counts.expanded, counts.total);
    } finally {
      await client.close();
    }
  });

  it("links every carried snapshot to its delivery", async () => {
    const client = new PGlite(dataPath);
    try {
      // Each inbound delivery that carried the snapshots of its activity and
      // object needs a receipt for each, as inbound persistence stores them.
      const { rows } = await client.query<{
        id: string;
        carriedObject: boolean;
        activity: number;
        object: number;
      }>(
        `SELECT d.id, d.carried_object_snapshot AS "carriedObject",
                count(*) FILTER (WHERE r.role = 'activity')::int AS activity,
                count(*) FILTER (WHERE r.role = 'object')::int AS object
           FROM activity_deliveries d
           LEFT JOIN revision_receipts r ON r.delivery_id = d.id
          WHERE d.direction = 'inbound' AND d.carried_snapshot
          GROUP BY d.id, d.carried_object_snapshot`,
      );
      assert.ok(rows.length > 0);
      for (const row of rows) {
        assert.deepEqual(
          [row.activity, row.object],
          [1, row.carriedObject ? 1 : 0],
          row.id,
        );
      }
    } finally {
      await client.close();
    }
  });

  it("refuses a store that was seeded before", async () => {
    await assert.rejects(seed(dataPath), (error: { stderr?: string }) => {
      assert.match(error.stderr ?? "", /already seeded/u);
      return true;
    });
  });
});
