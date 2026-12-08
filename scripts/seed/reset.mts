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

// Empties a development PGlite store so that it can be seeded again.  Run
// it through `mise run seed:reset` while `mise run dev` is stopped: it takes
// the store's lock, which a running server holds.  It is a development tool:
// never point it at a store that holds data to keep.
//
// oxlint-disable no-console no-await-in-loop
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import {
  PgliteStoreError,
  lockPersistentPglite,
} from "@drfed/models/pglite-store";

const DEFAULT_DATA_PATH = ".pgdata";
// The lock file must outlive every owner; see lockPersistentPglite().
const LOCK_FILE = ".drfed.lock";
// Every PostgreSQL data directory has it, so it tells a store from any
// other directory.
const VERSION_FILE = "PG_VERSION";

/** What resetting a data directory found. */
export type ResetOutcome = "missing" | "empty" | "reset";

/** Refuses to empty a directory that is not a PGlite store. */
export class NotAStoreError extends Error {
  constructor(dataPath: string) {
    super(
      `${dataPath} is not a PGlite data directory, so nothing was removed.`,
    );
    this.name = "NotAStoreError";
  }
}

/**
 * Removes everything but the lock file from a PGlite data directory, holding
 * its lock.  A directory that is not a PGlite store is left as it is.
 * @returns What the directory held.
 */
export async function resetStore(dataPath: string): Promise<ResetOutcome> {
  let entries: string[];
  try {
    entries = await readdir(dataPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
  const contents = entries.filter((entry) => entry !== LOCK_FILE);
  if (contents.length < 1) return "empty";
  if (!contents.includes(VERSION_FILE)) throw new NotAStoreError(dataPath);
  const lock = await lockPersistentPglite(dataPath);
  try {
    for (const entry of await readdir(lock.dataPath)) {
      if (entry === LOCK_FILE || entry === VERSION_FILE) continue;
      await rm(join(lock.dataPath, entry), { recursive: true, force: true });
    }
    // Last, so that a reset that fails partway still finds a store to retry.
    await rm(join(lock.dataPath, VERSION_FILE), { force: true });
  } finally {
    await lock.release();
  }
  return "reset";
}

async function main(): Promise<void> {
  const dataPath = process.env.usage_data_path ?? DEFAULT_DATA_PATH;
  const outcome = await resetStore(dataPath);
  if (outcome === "missing") console.log(`${dataPath} does not exist.`);
  else if (outcome === "empty") console.log(`${dataPath} is already empty.`);
  else {
    const seed =
      dataPath === DEFAULT_DATA_PATH
        ? "mise run seed"
        : `mise run seed --data-path ${JSON.stringify(dataPath)}`;
    console.log(`Emptied ${dataPath}; run ${seed} to seed it again.`);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (error instanceof PgliteStoreError && error.code === "locked") {
      console.error(`${error.message}  Stop mise run dev first.`);
    } else if (error instanceof NotAStoreError) {
      console.error(error.message);
    } else {
      console.error(error);
    }
    process.exitCode = 1;
  }
}
