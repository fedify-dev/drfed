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

import { evaluate, parse } from "@humanwhocodes/momoa";

/** The source keys and list indexes leading to a value; `[]` is the root. */
export type FieldPath = readonly (string | number)[];

/** A JSON object, as the server takes for a document. */
export type JsonObject = Readonly<Record<string, unknown>>;

/** A finding about the raw text, placed at a range of UTF-16 offsets. */
export interface RawDiagnostic {
  readonly source: "syntax" | "json" | "server" | "permission";
  readonly severity: "error" | "warning";
  readonly range: readonly [number, number];
  readonly path?: FieldPath;
  readonly category?: string;
  readonly reason?: string;
  readonly message: string;
}

/**
 * The raw text read as a document: either the value to submit, or the
 * finding that keeps it from being submitted.
 */
export type RawParseResult =
  | { readonly ok: true; readonly value: JsonObject }
  | { readonly ok: false; readonly diagnostic: RawDiagnostic };

interface LocatedError {
  readonly offset: number;
  readonly message: string;
}

const isLocatedError = (error: unknown): error is LocatedError =>
  error instanceof Error &&
  "offset" in error &&
  typeof error.offset === "number";

const rootDescriptions: Readonly<Record<string, string>> = {
  Array: "an array",
  String: "a string",
  Number: "a number",
  Boolean: "a Boolean",
  Null: "null",
};

/**
 * Parses the raw text with Momoa in strict JSON mode.  A syntax error makes
 * no value, and neither does a root other than an object, since the server
 * takes a JSON object.  The value is what `JSON.parse()` makes of the same
 * text, with a `__proto__` key kept as an own property.
 * @param text The raw text.
 * @returns The value, or the finding that keeps the text from making one.
 */
export function parseRawJson(text: string): RawParseResult {
  let document: ReturnType<typeof parse>;
  try {
    document = parse(text, { mode: "json", ranges: true });
  } catch (error) {
    if (!isLocatedError(error)) throw error;
    const start = Math.min(error.offset, text.length);
    return {
      ok: false,
      diagnostic: {
        source: "syntax",
        severity: "error",
        range: [start, Math.min(start + 1, text.length)],
        message: error.message,
      },
    };
  }
  const root = document.body;
  const value = evaluate(root);
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return { ok: true, value };
  }
  const [start, end] = root.range ?? [0, text.length];
  const description = rootDescriptions[root.type] ?? root.type;
  return {
    ok: false,
    diagnostic: {
      source: "json",
      severity: "error",
      range: [start, end],
      message: `The document must be a JSON object, not ${description}.`,
    },
  };
}
