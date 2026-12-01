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

import { AbsoluteIri, parseSearchInstant } from "@drfed/search-query";
import { Kind } from "graphql";

import builder from "./builder.ts";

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
    LT: { value: "lt" },
    LE: { value: "le" },
    GT: { value: "gt" },
    GE: { value: "ge" },
  } as const,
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
