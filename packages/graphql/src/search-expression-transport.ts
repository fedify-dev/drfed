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

import {
  AbsoluteIri,
  type CheckedExpression,
  type Expression,
  type Literal,
  type PropertyPath,
  checkExpression,
  createPropertyPath,
  maxExpressionBudget,
  maxExpressionDepth,
  parseSearchInstant,
} from "@drfed/search-query";
import { PothosValidationError } from "@pothos/core";
import { Kind } from "graphql";

import builder from "./builder.ts";
import { searchTimeOperators } from "./search-expression-wire.ts";

function readIri(value: unknown): AbsoluteIri {
  const iri = typeof value === "string" ? AbsoluteIri.parse(value) : undefined;
  if (iri === undefined) throw new TypeError("Expected an absolute IRI.");
  return iri;
}

builder.scalarType("IRI", {
  description: "An absolute IRI whose original spelling is preserved.",
  parseValue: readIri,
  parseLiteral(node) {
    return readIri(node.kind === Kind.STRING ? node.value : undefined);
  },
  serialize(value) {
    return value.value;
  },
});

function readSearchInstant(value: unknown): Temporal.Instant {
  if (typeof value !== "string") {
    throw new TypeError("Expected an instant string.");
  }
  const parsed = parseSearchInstant(value, true);
  if (!parsed.ok) throw new TypeError(parsed.error);
  return parsed.instant;
}

builder.scalarType("SearchInstant", {
  description:
    "A timestamp for search comparisons, with an explicit UTC offset and up to nine fractional digits. Leap seconds are not accepted.",
  parseValue: readSearchInstant,
  parseLiteral(node) {
    return readSearchInstant(
      node.kind === Kind.STRING ? node.value : undefined,
    );
  },
  serialize(value) {
    return value.toString();
  },
});

const SearchLiteralInput = builder.inputType("SearchLiteralInput", {
  isOneOf: true,
  fields: (t) => ({
    text: t.string(),
    iri: t.field({ type: "IRI" }),
    time: t.field({ type: "SearchInstant" }),
  }),
});

const SearchEqualityInput = builder.inputType("SearchEqualityInput", {
  fields: (t) => ({
    path: t.field({ type: ["IRI"], required: true }),
    value: t.field({ type: SearchLiteralInput, required: true }),
  }),
});

const SearchContainsInput = builder.inputType("SearchContainsInput", {
  fields: (t) => ({
    path: t.field({ type: ["IRI"], required: true }),
    text: t.string({ required: true }),
  }),
});

const SearchTimeOperator = builder.enumType("SearchTimeOperator", {
  values: {
    LT: { value: searchTimeOperators.LT },
    LE: { value: searchTimeOperators.LE },
    GT: { value: searchTimeOperators.GT },
    GE: { value: searchTimeOperators.GE },
  },
});

const SearchTimeOrderInput = builder.inputType("SearchTimeOrderInput", {
  fields: (t) => ({
    path: t.field({ type: ["IRI"], required: true }),
    operator: t.field({ type: SearchTimeOperator, required: true }),
    time: t.field({ type: "SearchInstant", required: true }),
  }),
});

type SearchPairInput = {
  left: SearchExpression;
  right: SearchExpression;
};

// Pothos needs each field to be nullable here. GraphQL coercion guarantees
// exactly one of them is present and non-null before a resolver sees it.
type SearchExpression = {
  and?: SearchPairInput | null | undefined;
  or?: SearchPairInput | null | undefined;
  not?: SearchExpression | null | undefined;
  eq?: typeof SearchEqualityInput.$inferInput | null | undefined;
  contains?: typeof SearchContainsInput.$inferInput | null | undefined;
  timeOrder?: typeof SearchTimeOrderInput.$inferInput | null | undefined;
};

export const SearchExpressionInput = builder.inputRef<SearchExpression, false>(
  "SearchExpressionInput",
);

const SearchPair = builder
  .inputRef<SearchPairInput, false>("SearchPairInput")
  .implement({
    fields: (t) => ({
      left: t.field({ type: SearchExpressionInput, required: true }),
      right: t.field({ type: SearchExpressionInput, required: true }),
    }),
  });

// Use the ref to break the circular TypeScript inference; implement it with
// inputType so the recursive variant is marked as oneOf in the schema.
builder.inputType(SearchExpressionInput, {
  isOneOf: true,
  fields: (t) => ({
    and: t.field({ type: SearchPair }),
    or: t.field({ type: SearchPair }),
    not: t.field({ type: SearchExpressionInput }),
    eq: t.field({ type: SearchEqualityInput }),
    contains: t.field({ type: SearchContainsInput }),
    timeOrder: t.field({ type: SearchTimeOrderInput }),
  }),
});

function decodeLiteral(value: typeof SearchLiteralInput.$inferInput): Literal {
  if (value.text !== undefined) return { kind: "string", value: value.text };
  if (value.iri !== undefined) return { kind: "iri", value: value.iri };
  return { kind: "time", value: value.time };
}

/**
 * Reconstructs Canon from an expression already coerced by GraphQL.
 * @param input The coerced input, with its scalars already parsed.
 * @returns A checked expression ready to compile.
 * @throws {PothosValidationError} If the expression exceeds search limits
 * or violates a search-specific value rule.
 */
export function fromGraphQLInput(input: SearchExpression): CheckedExpression {
  // Limit work before constructing the intermediate tree. Nodes and path
  // segments each cost at least one unit in the full checked-expression budget.
  let budget = maxExpressionBudget;
  function spend(amount: number): void {
    budget -= amount;
    if (budget < 0) {
      throw new PothosValidationError(
        "Search expression exceeds its size budget",
      );
    }
  }

  function decodePath(values: readonly AbsoluteIri[]): PropertyPath {
    spend(values.length);
    const path = createPropertyPath(values);
    if (path === undefined) {
      throw new PothosValidationError("Search property path cannot be empty");
    }
    return path;
  }

  function decode(node: SearchExpression, depth: number): Expression {
    if (depth > maxExpressionDepth) {
      throw new PothosValidationError(
        `Search expression depth exceeds ${maxExpressionDepth}`,
      );
    }
    spend(1);
    const { and, or, not, eq, contains, timeOrder } = node;
    if (and != null) {
      return {
        kind: "and",
        left: decode(and.left, depth + 1),
        right: decode(and.right, depth + 1),
      };
    }
    if (or != null) {
      return {
        kind: "or",
        left: decode(or.left, depth + 1),
        right: decode(or.right, depth + 1),
      };
    }
    if (not != null) return { kind: "not", operand: decode(not, depth + 1) };
    if (eq != null) {
      return {
        kind: "comparison",
        operator: "eq",
        path: decodePath(eq.path),
        value: decodeLiteral(eq.value),
      };
    }
    if (contains != null) {
      return {
        kind: "comparison",
        operator: "contains",
        path: decodePath(contains.path),
        value: { kind: "string", value: contains.text },
      };
    }
    if (timeOrder != null) {
      return {
        kind: "comparison",
        operator: timeOrder.operator,
        path: decodePath(timeOrder.path),
        value: { kind: "time", value: timeOrder.time },
      };
    }
    throw new PothosValidationError("Expected a search expression variant");
  }

  const checked = checkExpression(decode(input, 1));
  if (!checked.ok) throw new PothosValidationError(checked.error);
  return checked.expression;
}
