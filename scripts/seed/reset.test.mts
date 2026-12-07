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
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  PgliteStoreError,
  openPersistentPglite,
} from "@drfed/models/pglite-store";

import { resetStore } from "./reset.mts";

async function withDirectory(
  run: (path: string) => Promise<void>,
): Promise<void> {
  const path = await mkdtemp(join(tmpdir(), "drfed-seed-reset-"));
  try {
    await run(path);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

/** Creates a PGlite store with a table in it. */
async function createStore(dataPath: string): Promise<void> {
  const store = await openPersistentPglite(dataPath);
  try {
    await store.ready;
    await store.client.exec("CREATE TABLE seeded (id integer)");
  } finally {
    await store.close();
  }
}

describe("resetStore()", () => {
  it("empties a store but keeps its lock file", async () => {
    await withDirectory(async (directory) => {
      const dataPath = join(directory, "store");
      await createStore(dataPath);
      assert.equal(await resetStore(dataPath), "reset");
      assert.deepEqual(await readdir(dataPath), [".drfed.lock"]);
      assert.equal(await resetStore(dataPath), "empty");

      const store = await openPersistentPglite(dataPath);
      try {
        await store.ready;
        const { rows } = await store.client.query(
          "SELECT to_regclass('seeded') AS seeded",
        );
        assert.deepEqual(rows, [{ seeded: null }]);
      } finally {
        await store.close();
      }
    });
  });

  it("refuses a store another owner holds", async () => {
    await withDirectory(async (directory) => {
      const dataPath = join(directory, "store");
      await createStore(dataPath);
      const store = await openPersistentPglite(dataPath);
      try {
        await store.ready;
        await assert.rejects(
          resetStore(dataPath),
          (error) =>
            error instanceof PgliteStoreError && error.code === "locked",
        );
      } finally {
        await store.close();
      }
      assert.ok((await readdir(dataPath)).includes("PG_VERSION"));
    });
  });

  it("leaves a directory that is not a store", async () => {
    await withDirectory(async (directory) => {
      const dataPath = join(directory, "notes");
      await mkdir(dataPath);
      await writeFile(join(dataPath, "notes.txt"), "keep me");
      await assert.rejects(
        resetStore(dataPath),
        /not a PGlite data directory/u,
      );
      assert.deepEqual(await readdir(dataPath), ["notes.txt"]);
    });
  });

  it("reports a directory that does not exist", async () => {
    await withDirectory(async (directory) => {
      assert.equal(await resetStore(join(directory, "none")), "missing");
    });
  });
});
