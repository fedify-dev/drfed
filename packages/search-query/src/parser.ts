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
  Parser,
  choice,
  endOfInput,
  fail,
  many,
  optionalWhitespace,
  recursiveParser,
  sequenceOf,
  str,
  succeedWith,
  updateData,
  updateError,
  updateResult,
} from "arcsecond";

import {
  AbsoluteIri,
  type CheckedExpression,
  type Comparison,
  type Expression,
  type IriLiteral,
  type PropertyPath,
  type TimeLiteral,
  checkExpression,
  createPropertyPath,
  maxExpressionDepth,
  parseSearchInstant,
} from "./expression.ts";
import {
  iri,
  keyword,
  lexeme,
  orderingOperator,
  punctuation,
  quotedString,
} from "./lexemes.ts";

const maxQueryBytes = 4096;

const segment = sequenceOf([str("."), iri]).map(([, value]) => value);

/**
 * Parses a nonempty path of adjacent `.<IRI>` segments, followed by optional
 * whitespace. Checks absolute IRIs without rewriting them or resolving aliases.
 */
export const propertyPath: Parser<PropertyPath> = lexeme(
  sequenceOf([segment, many(segment)]).chain<PropertyPath>((parts) => {
    if (parts === undefined) return fail("Expected a property path");
    const [first, rest] = parts;
    const path: AbsoluteIri[] = [];
    for (const spelling of [first, ...rest]) {
      const value = AbsoluteIri.parse(spelling);
      if (value === undefined) {
        return fail("Expected an absolute IRI in the property path");
      }
      path.push(value);
    }
    const checked = createPropertyPath(path);
    return checked === undefined
      ? fail("Expected a property path")
      : succeedWith(checked);
  }),
);

const timeLiteral = sequenceOf([keyword("TIME"), quotedString])
  .map(([, { value }]) => value)
  .chain<TimeLiteral>((value) => {
    if (value === undefined) {
      return fail("Expected a timestamp with an explicit UTC offset");
    }
    const parsed = parseSearchInstant(value);
    return parsed.ok
      ? succeedWith({ kind: "time", value: parsed.instant })
      : fail(parsed.error);
  });

const comparisonOperator = choice([
  punctuation("=").map(() => "eq" as const),
  punctuation("~=").map(() => "contains" as const),
  orderingOperator,
]);
const iriLiteral = lexeme(iri).chain<IriLiteral>((spelling) => {
  const value =
    spelling === undefined ? undefined : AbsoluteIri.parse(spelling);
  return value === undefined
    ? fail("Expected an absolute IRI literal")
    : succeedWith({ kind: "iri", value });
});
const equalityLiteral = choice([quotedString, timeLiteral, iriLiteral]);

/** Parses a single comparison, enforcing its operator's literal type. */
export const comparison: Parser<Comparison> = sequenceOf([
  propertyPath,
  comparisonOperator,
]).chain<Comparison>((head) => {
  if (head === undefined) return fail("Expected a property path and operator");
  const [path, operator] = head;
  switch (operator) {
    case "eq":
      return equalityLiteral.map((value) => ({
        kind: "comparison",
        path,
        operator,
        value,
      }));
    case "contains":
      return quotedString.map((value) => ({
        kind: "comparison",
        path,
        operator,
        value,
      }));
    default:
      return timeLiteral.map((value) => ({
        kind: "comparison",
        path,
        operator,
        value,
      }));
  }
});

interface Nesting {
  depth: number;
  exceeded: boolean;
}

function nested(parser: Parser<Expression>): Parser<Expression> {
  return new Parser((state) => {
    if (state.isError) return state;
    const nesting = state.data as Nesting;
    if (nesting.depth >= maxExpressionDepth) {
      nesting.exceeded = true;
      return fail("Search expression nesting limit exceeded").p(state);
    }
    nesting.depth += 1;
    try {
      return parser.p(state);
    } finally {
      nesting.depth -= 1;
    }
  });
}

const expression: Parser<Expression> = recursiveParser(() => disjunction);
const unary: Parser<Expression> = recursiveParser(() =>
  choice([
    sequenceOf([keyword("NOT"), nested(unary)]).map<Expression>(
      ([, operand]) => ({ kind: "not", operand }),
    ),
    sequenceOf([punctuation("("), nested(expression), punctuation(")")]).map(
      ([, inner]) => inner,
    ),
    comparison,
  ]),
);

function binary(
  kind: "and" | "or",
  operand: Parser<Expression>,
): Parser<Expression> {
  const operator = keyword(kind === "and" ? "AND" : "OR");
  const tail = sequenceOf([operator, operand]).map(([, right]) => right);
  return sequenceOf([operand, many(tail)]).map(([first, rest]) =>
    rest.reduce<Expression>((left, right) => ({ kind, left, right }), first),
  );
}

const conjunction = binary("and", unary);
const disjunction = binary("or", conjunction);

const completeQuery = sequenceOf([
  optionalWhitespace,
  expression,
  endOfInput,
]).map(([, result]) => result);

const checkedQuery = new Parser<CheckedExpression>((state) => {
  if (state.isError) return state;
  if (state.dataView.byteLength > maxQueryBytes) {
    return updateError(
      state,
      `Search query exceeds ${maxQueryBytes} UTF-8 bytes`,
    );
  }
  const nesting: Nesting = { depth: 0, exceeded: false };
  const result = completeQuery.p(updateData(state, nesting));
  // Arcsecond alternatives can backtrack over a nesting error.
  if (nesting.exceeded) {
    return updateError(
      { ...state, index: result.index },
      `Search query nesting exceeds ${maxExpressionDepth}`,
    );
  }
  if (result.isError) {
    return updateError({ ...state, index: result.index }, result.error);
  }
  const checked = checkExpression(result.result);
  return checked.ok
    ? updateResult(result, checked.expression)
    : updateError({ ...state, index: result.index }, checked.error);
});

/** Parses a complete query with bounded input, syntax nesting, and AST depth. */
export const queryParser = {
  run(text: string): ReturnType<Parser<CheckedExpression>["run"]> {
    // Arcsecond encodes strings as UTF-8 before invoking its parser callbacks.
    // Reject invalid UTF-16 before that encoding can replace it with U+FFFD.
    if (text.length > maxQueryBytes) {
      return {
        isError: true,
        error: `Search query exceeds ${maxQueryBytes} UTF-8 bytes`,
        index: 0,
        data: null,
      };
    }
    if (!text.isWellFormed()) {
      return {
        isError: true,
        error: "Search query cannot contain unpaired surrogates",
        index: 0,
        data: null,
      };
    }
    return checkedQuery.run(text);
  },
};
