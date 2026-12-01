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
import { AbsoluteIri, queryParser } from "@drfed/search-query";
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
async function execute(input: unknown, source?: string) {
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
    const { result, coerced } = await execute({
      timeOrder: { path: [property], operator: "GE", time: instant.toString() },
    });
    assert.equal(result.errors, undefined);
    const { timeOrder } = coerced as {
      timeOrder: { operator: string; time: Temporal.Instant };
    };
    assert.equal(timeOrder.operator, "ge");
    assert.equal(timeOrder.time.epochNanoseconds, instant.epochNanoseconds);
  });
});
