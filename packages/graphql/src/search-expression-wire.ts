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

import type {
  CheckedExpression,
  Expression,
  Literal,
} from "@drfed/search-query";

export const searchTimeOperators = {
  LT: "lt",
  LE: "le",
  GT: "gt",
  GE: "ge",
} as const;

type WireTimeOperator = keyof typeof searchTimeOperators;

const wireTimeOperators = {
  lt: "LT",
  le: "LE",
  gt: "GT",
  ge: "GE",
} as const satisfies {
  [Key in WireTimeOperator as (typeof searchTimeOperators)[Key]]: Key;
};

type WireLiteral = { text: string } | { iri: string } | { time: string };
type WirePair = { left: SearchExpressionWire; right: SearchExpressionWire };

/** The JSON representation of the GraphQL `SearchExpressionInput`. */
export type SearchExpressionWire =
  | { and: WirePair }
  | { or: WirePair }
  | { not: SearchExpressionWire }
  | { eq: { path: string[]; value: WireLiteral } }
  | { contains: { path: string[]; text: string } }
  | { timeOrder: { path: string[]; operator: WireTimeOperator; time: string } };

function encodeLiteral(literal: Literal): WireLiteral {
  // oxlint-disable-next-line default-case -- Keep literal encoding exhaustive.
  switch (literal.kind) {
    case "string":
      return { text: literal.value };
    case "iri":
      return { iri: literal.value.value };
    case "time":
      return { time: literal.value.toString() };
  }
}

function encode(node: Expression): SearchExpressionWire {
  // oxlint-disable-next-line default-case -- Keep expression encoding exhaustive.
  switch (node.kind) {
    case "and":
      return { and: { left: encode(node.left), right: encode(node.right) } };
    case "or":
      return { or: { left: encode(node.left), right: encode(node.right) } };
    case "not":
      return { not: encode(node.operand) };
    case "comparison": {
      const { operator, value } = node;
      const path = node.path.map((iri) => iri.value);
      if (operator === "eq") {
        return { eq: { path, value: encodeLiteral(value) } };
      }
      if (operator === "contains") {
        return { contains: { path, text: value.value } };
      }
      return {
        timeOrder: {
          path,
          operator: wireTimeOperators[operator],
          time: value.value.toString(),
        },
      };
    }
  }
}

/**
 * Encodes a checked expression without importing the GraphQL server.
 * @param expression The checked tree to send.
 * @returns The JSON value for the GraphQL expression variable.
 */
export function toGraphQLInput(
  expression: CheckedExpression,
): SearchExpressionWire {
  return encode(expression.tree);
}
