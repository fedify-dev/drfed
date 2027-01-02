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

import { evaluate, parse, tokenize } from "@humanwhocodes/momoa";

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
  let value: ReturnType<typeof evaluate>;
  try {
    document = parse(text, { mode: "json", ranges: true });
    value = evaluate(document.body);
  } catch (error) {
    if (isLocatedError(error)) {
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
    if (error instanceof RangeError) {
      return {
        ok: false,
        diagnostic: {
          source: "syntax",
          severity: "error",
          range: [0, Math.min(1, text.length)],
          message: "The JSON document is nested too deeply to parse.",
        },
      };
    }
    throw error;
  }
  const root = document.body;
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

const openers = new Set(["LBrace", "LBracket"]);
const closers = new Set(["RBrace", "RBracket"]);

/**
 * Reindents valid JSON text by rewriting only the whitespace between its
 * tokens.  Every token keeps its source text, so the formatted text has the
 * same duplicate keys, number spellings, and string escapes as the input,
 * which re-serializing the parsed value would lose.
 * @param text The raw text.
 * @param indent The indentation of one level.
 * @returns The formatted text, or `undefined` when the text is not valid JSON.
 */
export function formatRawJson(text: string, indent = "  "): string | undefined {
  try {
    parse(text, { mode: "json" });
  } catch {
    return undefined;
  }
  const tokens = tokenize(text, { mode: "json", ranges: true });
  let depth = 0;
  let output = "";
  const newline = () => `\n${indent.repeat(depth)}`;
  for (const [index, token] of tokens.entries()) {
    const [start, end] = token.range ?? [
      token.loc.start.offset,
      token.loc.end.offset,
    ];
    const source = text.slice(start, end);
    const next = tokens[index + 1];
    if (openers.has(token.type)) {
      output += source;
      if (next !== undefined && !closers.has(next.type)) {
        depth += 1;
        output += newline();
      }
    } else if (closers.has(token.type)) {
      const previous = tokens[index - 1];
      if (previous !== undefined && !openers.has(previous.type)) {
        depth -= 1;
        output += newline();
      }
      output += source;
    } else if (token.type === "Comma") {
      output += `${source}${newline()}`;
    } else if (token.type === "Colon") {
      output += `${source} `;
    } else {
      output += source;
    }
  }
  return output;
}
