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
import { describe, it } from "node:test";

import { schema } from "@drfed/graphql/schema";
import { fromGraphQLInput } from "@drfed/graphql/search-expression-transport";
import {
  type SearchExpressionWire,
  toGraphQLInput,
} from "@drfed/graphql/search-expression-wire";
import {
  AbsoluteIri,
  maxExpressionBudget,
  maxExpressionDepth,
  queryParser,
} from "@drfed/search-query";
import {
  GraphQLBoolean,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLSchema,
  graphql,
  isInputObjectType,
} from "graphql";

// Exercise the registered inputs through GraphQL execution, independently
// of authorization, the database, and the future search field.
async function execute(
  input: unknown,
  source?: string,
  consume?: (value: Parameters<typeof fromGraphQLInput>[0]) => void,
) {
  const expression = schema.getType("SearchExpressionInput");
  assert.ok(isInputObjectType(expression) && expression.isOneOf);
  let coerced: unknown;
  const fixture = new GraphQLSchema({
    query: new GraphQLObjectType({
      name: "Query",
      fields: {
        accept: {
          type: GraphQLBoolean,
          args: { expression: { type: new GraphQLNonNull(expression) } },
          resolve(_, args) {
            coerced = args.expression;
            consume?.(args.expression);
            return true;
          },
        },
      },
    }),
  });
  const result = await graphql({
    schema: fixture,
    source:
      source ??
      "query ($expression: SearchExpressionInput!) { accept(expression: $expression) }",
    variableValues: { expression: input },
  });
  return { result, coerced };
}

describe("search input coercion", () => {
  const property = "https://EXAMPLE.test/Dürst";
  const actor = "ap://did:key:z6Mkabc/actor";
  const eq = { path: [property], value: { iri: actor } };

  it("rejects malformed recursive variants before resolving", async () => {
    const cases = [
      [{}, /Exactly one key/iu],
      [{ not: null }, /must be non-null/iu],
      [{ eq, not: { eq } }, /Exactly one key/iu],
      [{ and: { left: { eq } } }, /right/iu],
      [{ not: { eq: { path: [property] } } }, /value/iu],
      [
        { eq: { ...eq, value: { text: actor, iri: actor } } },
        /Exactly one key/iu,
      ],
    ] as const;
    await Promise.all(
      cases.map(async ([input, message]) => {
        const { result, coerced } = await execute(input);
        assert.match(result.errors?.[0]?.message ?? "", message);
        assert.equal(coerced, undefined);
      }),
    );
  });

  it("preserves IRI spelling for variables and inline literals", async () => {
    const variable = await execute({ not: { eq } });
    const inline = await execute(
      undefined,
      `{ accept(expression: { not: { eq: {
        path: [${JSON.stringify(property)}], value: { iri: ${JSON.stringify(actor)} }
      } } }) }`,
    );
    for (const { result, coerced } of [variable, inline]) {
      assert.equal(result.errors, undefined);
      const {
        not: {
          eq: {
            path: [segment],
            value: { iri },
          },
        },
      } = coerced as {
        not: { eq: { path: AbsoluteIri[]; value: { iri: AbsoluteIri } } };
      };
      assert.ok(segment instanceof AbsoluteIri && iri instanceof AbsoluteIri);
      assert.equal(segment.value, property);
      assert.equal(iri.value, actor);
    }
  });

  it("rejects invalid scalar variables and inline literals", async () => {
    const leapSecond = "2016-12-31T23:59:60Z";
    for (const { result, coerced } of await Promise.all([
      execute({ eq: { ...eq, path: ["https://example.test/%zz"] } }),
      execute(
        undefined,
        "{ accept(expression: { eq: { path: [], value: { iri: 42 } } }) }",
      ),
      execute({
        timeOrder: { path: [property], operator: "GE", time: leapSecond },
      }),
      execute(
        undefined,
        `{ accept(expression: { eq: {
        path: [], value: { time: "${leapSecond}" }
      } }) }`,
      ),
    ])) {
      assert.ok(result.errors?.length);
      assert.equal(coerced, undefined);
    }
  });

  it("preserves nanoseconds when a parsed time crosses a UTC year boundary", async () => {
    const parsed = queryParser.run(
      `.<${property}> >= TIME "0000-01-01T00:00:00.123456789+01:00"`,
    );
    if (parsed.isError) assert.fail(parsed.error);
    const expression = parsed.result;
    assert.ok(
      expression.kind === "comparison" && expression.value.kind === "time",
    );
    const instant = expression.value.value;
    const wire = toGraphQLInput(expression);
    assert.deepEqual(wire, {
      timeOrder: { path: [property], operator: "GE", time: instant.toString() },
    });
    const { result } = await execute(wire, undefined, (input) => {
      const decoded = fromGraphQLInput(input);
      assert.ok(decoded.kind === "comparison" && decoded.value.kind === "time");
      assert.equal(decoded.operator, "ge");
      assert.equal(
        decoded.value.value.epochNanoseconds,
        instant.epochNanoseconds,
      );
    });
    assert.equal(result.errors, undefined);
  });

  it("round-trips a checked tree through JSON variables and GraphQL coercion", async () => {
    const path = `.<${property}>`;
    const pair = `${path} = <${actor}> AND NOT ${path}.<urn:content> ~= ""`;
    const time = 'TIME "2026-11-24T09:00:00.123456789+09:00"';
    const parsed = queryParser.run(
      `(${pair}) OR (${path} = "Ada" AND ${path} = ${time})`,
    );
    if (parsed.isError) assert.fail(parsed.error);
    const wire = toGraphQLInput(parsed.result);
    const { result } = await execute(
      JSON.parse(JSON.stringify(wire)),
      undefined,
      (input) => {
        const decoded = fromGraphQLInput(input);
        assert.ok(Object.isFrozen(decoded));
        assert.deepEqual(toGraphQLInput(decoded), wire);
      },
    );
    assert.equal(result.errors, undefined);
    assert.equal(result.data?.accept, true);
  });

  it("rejects expressions that coerce but violate search-specific rules", async () => {
    let deeplyNested: SearchExpressionWire = { eq };
    for (let depth = 0; depth < maxExpressionDepth; depth += 1) {
      deeplyNested = { not: deeplyNested };
    }
    const cases: [SearchExpressionWire, RegExp][] = [
      [{ eq: { ...eq, path: [] } }, /path cannot be empty/iu],
      [deeplyNested, /depth exceeds/iu],
      [
        { contains: { path: [property], text: "한".repeat(1500) } },
        /size budget/iu,
      ],
      [
        {
          contains: {
            path: Array<string>(maxExpressionBudget).fill("urn:x"),
            text: "",
          },
        },
        /size budget/iu,
      ],
      [{ contains: { path: [property], text: "\0" } }, /cannot contain NUL/iu],
    ];
    await Promise.all(
      cases.map(async ([wire, message]) => {
        const { result, coerced } = await execute(
          wire,
          undefined,
          fromGraphQLInput,
        );
        assert.ok(coerced);
        assert.match(result.errors?.[0]?.message ?? "", message);
      }),
    );
  });
});
