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

import { parseIri } from "@fedify/vocab-runtime";

const iriConstruction = Symbol("AbsoluteIri construction");

/** A checked absolute IRI, kept in its original spelling for exact matches. */
export class AbsoluteIri {
  readonly #value: string;

  private constructor(value: string, token: typeof iriConstruction) {
    if (token !== iriConstruction) throw new TypeError("Use AbsoluteIri.parse");
    this.#value = value;
    Object.freeze(this);
  }

  get value(): string {
    return this.#value;
  }

  static parse(value: string): AbsoluteIri | undefined {
    if (
      typeof value !== "string" ||
      !/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(value) ||
      !value.isWellFormed() ||
      // oxlint-disable-next-line no-control-regex -- IRIs cannot contain controls.
      /[\s\x00-\x1f\x7f-\x9f<>"{}|\\^`]|%(?![\da-f]{2})/iu.test(value)
    ) {
      return undefined;
    }
    try {
      // Use Fedify's portable IRI support, but do not use the normalized URL.
      parseIri(value);
    } catch (error) {
      if (error instanceof TypeError) return undefined;
      throw error;
    }
    return new AbsoluteIri(value, iriConstruction);
  }
}

/** Ordered full property IRIs; traversal does not follow IRI references. */
export type PropertyPath = readonly [AbsoluteIri, ...AbsoluteIri[]];

/** @returns A nonempty immutable path, or undefined for an empty path. */
export function createPropertyPath(
  values: readonly AbsoluteIri[],
): PropertyPath | undefined {
  const [first, ...rest] = values;
  return first === undefined ? undefined : Object.freeze([first, ...rest]);
}

export type StringLiteral = { readonly kind: "string"; readonly value: string };
export type IriLiteral = { readonly kind: "iri"; readonly value: AbsoluteIri };
/** A document timestamp, not the search cutoff. */
export type TimeLiteral = {
  readonly kind: "time";
  readonly value: Temporal.Instant;
};
export type Literal = StringLiteral | IriLiteral | TimeLiteral;

// Temporal accepts leap seconds by clamping them to :59. Search rejects them.
const searchTimestamp =
  /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

/**
 * Reads a search timestamp without rounding or accepting leap seconds.
 * @param text The timestamp with an explicit UTC offset.
 * @param allowExtendedYear Whether to accept signed six-digit years. A
 * four-digit year with an offset may serialize to an extended UTC year.
 * @returns The instant or a diagnostic.
 */
export function parseSearchInstant(
  text: string,
  allowExtendedYear = false,
):
  | { readonly ok: true; readonly instant: Temporal.Instant }
  | { readonly ok: false; readonly error: string } {
  if (
    !searchTimestamp.test(text) ||
    (!allowExtendedYear && (text.startsWith("+") || text.startsWith("-")))
  ) {
    return {
      ok: false,
      error: "Expected a timestamp with an explicit UTC offset",
    };
  }
  try {
    return { ok: true, instant: Temporal.Instant.from(text) };
  } catch {
    return { ok: false, error: "Invalid timestamp" };
  }
}

export type Comparison = {
  readonly kind: "comparison";
  readonly path: PropertyPath;
} & (
  | { readonly operator: "eq"; readonly value: Literal }
  | { readonly operator: "contains"; readonly value: StringLiteral }
  | {
      readonly operator: "lt" | "le" | "gt" | "ge";
      readonly value: TimeLiteral;
    }
);

export type Expression =
  | Comparison
  | {
      readonly kind: "and";
      readonly left: Expression;
      readonly right: Expression;
    }
  | {
      readonly kind: "or";
      readonly left: Expression;
      readonly right: Expression;
    }
  | { readonly kind: "not"; readonly operand: Expression };

declare const checkedExpression: unique symbol;

/** An immutable, bounded search tree ready to compile, not a wire type. */
export type CheckedExpression = Expression & {
  readonly [checkedExpression]: true;
};

export const maxExpressionDepth = 32;
export const maxExpressionBudget = 4096;
const utf8 = new TextEncoder();

type CheckResult =
  | { readonly ok: true; readonly expression: CheckedExpression }
  | { readonly ok: false; readonly error: string };

/**
 * Takes a typed expression (not untrusted wire data), checks the remaining
 * search constraints, and snapshots the tree so caller mutations cannot
 * invalidate it. The budget counts nodes, path segments, and UTF-8 payload.
 * @param expression The typed tree to check.
 * @returns The checked snapshot or a diagnostic.
 */
export function checkExpression(expression: Expression): CheckResult {
  let budget = maxExpressionBudget;
  let error = "Search expression exceeds its size budget";

  function spend(amount: number): boolean {
    budget -= amount;
    return budget >= 0;
  }

  function spendText(value: string): boolean {
    return value.length <= budget && spend(utf8.encode(value).byteLength);
  }

  function snapshotLiteral(value: Literal): Literal | undefined {
    // oxlint-disable-next-line default-case -- Keep the literal walk exhaustive.
    switch (value.kind) {
      case "string":
        if (value.value.includes("\0") || !value.value.isWellFormed()) {
          error = "Search text cannot contain NUL or unpaired surrogates";
          return undefined;
        }
        return spendText(value.value)
          ? Object.freeze({ kind: value.kind, value: value.value })
          : undefined;
      case "iri":
        return spendText(value.value.value)
          ? Object.freeze({ kind: value.kind, value: value.value })
          : undefined;
      case "time": {
        const instant = Object.freeze(Temporal.Instant.from(value.value));
        return spendText(instant.toString())
          ? Object.freeze({ kind: value.kind, value: instant })
          : undefined;
      }
    }
  }

  function snapshotComparison(node: Comparison): Comparison | undefined {
    for (const iri of node.path) {
      if (!spend(1) || !spendText(iri.value)) return undefined;
    }
    const path = createPropertyPath(node.path);
    if (path === undefined) {
      error = "Search property path cannot be empty";
      return undefined;
    }
    const value = snapshotLiteral(node.value);
    if (value === undefined) return undefined;
    const { kind, operator } = node;
    switch (operator) {
      case "eq":
        return Object.freeze({ kind, path, operator, value });
      case "contains":
        if (value.kind === "string") {
          return Object.freeze({ kind, path, operator, value });
        }
        break;
      case "lt":
      case "le":
      case "gt":
      case "ge":
        if (value.kind === "time") {
          return Object.freeze({ kind, path, operator, value });
        }
        break;
      default:
        break;
    }
    error = "Invalid literal for the search operator";
    return undefined;
  }

  function snapshot(node: Expression, depth: number): Expression | undefined {
    if (depth > maxExpressionDepth) {
      error = `Search expression depth exceeds ${maxExpressionDepth}`;
      return undefined;
    }
    if (!spend(1)) return undefined;
    // oxlint-disable-next-line default-case -- Keep the expression walk exhaustive.
    switch (node.kind) {
      case "comparison":
        return snapshotComparison(node);
      case "not": {
        const operand = snapshot(node.operand, depth + 1);
        return operand === undefined
          ? undefined
          : Object.freeze({ kind: "not", operand });
      }
      case "and":
      case "or": {
        const left = snapshot(node.left, depth + 1);
        if (left === undefined) return undefined;
        const right = snapshot(node.right, depth + 1);
        return right === undefined
          ? undefined
          : Object.freeze({ kind: node.kind, left, right });
      }
    }
  }

  const checked = snapshot(expression, 1);
  return checked === undefined
    ? { ok: false, error }
    : { ok: true, expression: checked as CheckedExpression };
}
