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
import type { RelationsFilter as RelationsFilterImpl } from "drizzle-orm";
import type {
  PgAsyncDatabase,
  PgAsyncTransaction,
  PgQueryResultHKT,
} from "drizzle-orm/pg-core";

import { relations } from "./relations.ts";

/** The code postgres.js refuses a query with too many parameters with. */
const MAX_PARAMETERS_EXCEEDED = "MAX_PARAMETERS_EXCEEDED";

/** PostgreSQL's SQLSTATE for a message that breaks the protocol. */
const PROTOCOL_VIOLATION = "08P01";

/** The PostgreSQL routine that binds the parameters of a query. */
const BIND_ROUTINE = "exec_bind_message";

/**
 * Tells whether a query failed because it had more bind parameters than the
 * database driver can send in one message.  postgres.js refuses to send such
 * a query.  PGlite sends it with its parameter count wrapped, and PostgreSQL
 * refuses to bind it as a protocol violation.  Either way the query has no
 * effect and the connection stays usable.
 * @param error The error the query failed with, or one it caused.
 * @returns Whether it is.
 */
export function exceedsParameterLimit(error: unknown): boolean {
  for (
    let cause: unknown = error;
    cause != null && typeof cause === "object";
    cause = "cause" in cause ? cause.cause : undefined
  ) {
    if (!("code" in cause)) continue;
    if (cause.code === MAX_PARAMETERS_EXCEEDED) return true;
    if (
      cause.code === PROTOCOL_VIOLATION &&
      "routine" in cause &&
      cause.routine === BIND_ROUTINE
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A database instance.
 */
export type Database = PgAsyncDatabase<PgQueryResultHKT, typeof relations>;

/**
 * A transaction instance.
 */
export type Transaction = PgAsyncTransaction<
  PgQueryResultHKT,
  typeof relations
>;

/**
 * A filter for relations.
 */
export type RelationsFilter<T extends keyof typeof relations> =
  RelationsFilterImpl<(typeof relations)[T], typeof relations>;
