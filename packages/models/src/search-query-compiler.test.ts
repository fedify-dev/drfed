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
import { it } from "node:test";

import type { Database } from "@drfed/models";
import { compileExpression } from "@drfed/models/search-query-compiler";
import {
  AbsoluteIri,
  type Expression,
  checkExpression,
  createPropertyPath,
  queryParser,
} from "@drfed/search-query";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { withRevisionDatabase } from "./resource-revision-fixture.ts";

function withTemporaryDatabase(run: (db: Database) => Promise<void>) {
  return withRevisionDatabase("pglite", ({ db }) => run(db));
}

const content = "https://www.w3.org/ns/activitystreams#content";
const object = "https://www.w3.org/ns/activitystreams#object";
const actor = "ap://did:key:z6Mkabc/actor";
const hostileText = "Ada's $1 -- 慧";
const unusualProperty = "https://EXAMPLE.test/properties/Dürst'$";

function iri(spelling: string): AbsoluteIri {
  const checked = AbsoluteIri.parse(spelling);
  assert.ok(checked);
  return checked;
}

function propertyPath(...spellings: [string, ...string[]]) {
  const path = createPropertyPath(spellings.map(iri));
  assert.ok(path);
  return path;
}

async function assertMatches(
  query: string,
  documents: readonly unknown[],
  expected: readonly boolean[],
) {
  const parsed = queryParser.run(query);
  if (parsed.isError) assert.fail(parsed.error);
  assert.ok(parsed.result != null);
  const predicate = compileExpression(parsed.result, sql`candidate.document`);
  await withTemporaryDatabase(async (db) => {
    const rows = await db
      .select({ matched: predicate })
      .from(sql`jsonb_array_elements(${JSON.stringify(documents)}::text::jsonb)
        with ordinality as candidate(document, position)`)
      .orderBy(sql`candidate.position`);
    assert.deepEqual(
      rows.map(({ matched }) => matched),
      expected,
      query,
    );
  });
}

function equality(
  path: readonly [string, ...string[]],
  kind: "string" | "iri",
  value: string,
) {
  return compileTestExpression({
    kind: "comparison",
    operator: "eq",
    path: propertyPath(...path),
    value: kind === "iri" ? { kind, value: iri(value) } : { kind, value },
  });
}

function compileTestExpression(expression: Expression) {
  const checked = checkExpression(expression);
  if (!checked.ok) assert.fail(checked.error);
  return compileExpression(checked.expression, sql`candidate.document`);
}

it("matches any embedded value at the exact path without following references", async () => {
  await withTemporaryDatabase(async (db) => {
    const documents = [
      {
        id: "embedded",
        document: [
          {},
          {
            [object]: [
              { "@id": actor },
              {
                [content]: [
                  { "@value": "different" },
                  { "@value": hostileText, "@language": "en" },
                ],
              },
            ],
          },
        ],
      },
      {
        id: "reference",
        document: [
          { [object]: [{ "@id": actor }] },
          { "@id": actor, [content]: [{ "@value": hostileText }] },
        ],
      },
      {
        id: "wrong-path",
        document: [{ [content]: [{ "@value": hostileText }] }],
      },
      { id: "missing", document: null },
      {
        id: "wrong-shape",
        document: [{ [object]: { [content]: hostileText } }],
      },
    ];
    const result = await db
      .select({
        id: sql<string>`candidate.id`,
        matched: equality([object, content], "string", hostileText),
      })
      .from(sql`jsonb_to_recordset(${JSON.stringify(documents)}::text::jsonb)
        as candidate(id text, document jsonb)`)
      .orderBy(sql`candidate.id`);
    assert.deepEqual(result, [
      { id: "embedded", matched: true },
      { id: "missing", matched: false },
      { id: "reference", matched: false },
      { id: "wrong-path", matched: false },
      { id: "wrong-shape", matched: false },
    ]);
  });
});

// Regression test for
// https://github.com/fedify-dev/drfed/pull/191#discussion_r4765416537:
// a list value object keeps its members, so the path must walk into it.
it("matches values inside list objects, nested lists included", async () => {
  await withTemporaryDatabase(async (db) => {
    const documents = [
      {
        id: "list-step",
        document: [
          {
            [object]: [
              {
                "@list": [
                  { "@id": actor },
                  { [content]: [{ "@value": hostileText }] },
                ],
              },
            ],
          },
        ],
      },
      {
        id: "nested-list",
        document: [
          {
            [object]: [
              {
                "@list": [
                  { "@list": [{ [content]: [{ "@value": hostileText }] }] },
                ],
              },
            ],
          },
        ],
      },
      {
        id: "list-value",
        document: [
          {
            [object]: [
              { [content]: [{ "@list": [{ "@value": hostileText }] }] },
            ],
          },
        ],
      },
      {
        id: "list-reference",
        document: [
          { [object]: [{ "@list": [{ "@id": actor }] }] },
          { "@id": actor, [content]: [{ "@value": hostileText }] },
        ],
      },
      {
        id: "malformed-list",
        document: [
          {
            [object]: [{ "@list": { [content]: [{ "@value": hostileText }] } }],
          },
        ],
      },
    ];
    const result = await db
      .select({
        id: sql<string>`candidate.id`,
        matched: equality([object, content], "string", hostileText),
      })
      .from(sql`jsonb_to_recordset(${JSON.stringify(documents)}::text::jsonb)
        as candidate(id text, document jsonb)`)
      .orderBy(sql`candidate.id`);
    assert.deepEqual(result, [
      { id: "list-reference", matched: false },
      { id: "list-step", matched: true },
      { id: "list-value", matched: true },
      { id: "malformed-list", matched: false },
      { id: "nested-list", matched: true },
    ]);
  });
});

it("distinguishes IRI references, strings, and other value objects", async () => {
  await withTemporaryDatabase(async (db) => {
    const documents = [
      { id: "iri", document: [{ [object]: [{ "@id": actor }] }] },
      { id: "string", document: [{ [object]: [{ "@value": actor }] }] },
      {
        id: "typed-string",
        document: [
          {
            [object]: [
              {
                "@value": actor,
                "@type": "http://www.w3.org/2001/XMLSchema#string",
              },
            ],
          },
        ],
      },
      {
        id: "typed-time",
        document: [
          {
            [object]: [
              {
                "@value": actor,
                "@type": "http://www.w3.org/2001/XMLSchema#dateTime",
              },
            ],
          },
        ],
      },
      {
        id: "json",
        document: [{ [object]: [{ "@value": actor, "@type": "@json" }] }],
      },
      { id: "number", document: [{ [object]: [{ "@value": 42 }] }] },
    ];
    const result = await db
      .select({
        id: sql<string>`candidate.id`,
        iri: equality([object], "iri", actor),
        text: equality([object], "string", actor),
        number_text: equality([object], "string", "42"),
      })
      .from(sql`jsonb_to_recordset(${JSON.stringify(documents)}::text::jsonb)
        as candidate(id text, document jsonb)`)
      .orderBy(sql`candidate.id`);
    assert.deepEqual(result, [
      { id: "iri", iri: true, text: false, number_text: false },
      { id: "json", iri: false, text: false, number_text: false },
      { id: "number", iri: false, text: false, number_text: false },
      { id: "string", iri: false, text: true, number_text: false },
      { id: "typed-string", iri: false, text: true, number_text: false },
      { id: "typed-time", iri: false, text: false, number_text: false },
    ]);
  });
});

it("binds both full property paths and literal values as SQL parameters", () => {
  const query = new PgDialect().sqlToQuery(
    equality([object, unusualProperty], "string", hostileText),
  );
  assert.ok(query.params.includes(JSON.stringify([object, unusualProperty])));
  assert.match(query.sql, /\$\d+::text::jsonb/u);
  assert.ok(query.params.includes(hostileText));
  assert.ok(!query.sql.includes(unusualProperty));
  assert.ok(!query.sql.includes(hostileText));
});

it("matches case-insensitive substrings literally on the requested string path", async () => {
  await withTemporaryDatabase(async (db) => {
    const documents = [
      [
        {
          [content]: [{ "@value": "prefix aDa%_! suffix", "@language": "en" }],
        },
      ],
      [{ [content]: [{ "@value": "AdaXYZx!" }] }],
      [{ [content]: [{ "@value": "Ada%_x" }] }],
      [{ [object]: [{ "@value": "Ada%_!" }] }],
      [{ [content]: [{ "@id": "Ada%_!" }] }],
      [{ [content]: [{ "@value": "Ada%_!", "@type": "@json" }] }],
      [
        {
          [content]: [
            {
              "@value": "Ada%_!",
              "@type": "http://www.w3.org/2001/XMLSchema#dateTime",
            },
          ],
        },
      ],
      [
        {
          [content]: [
            {
              "@value": "Ada%_!",
              "@type": "http://www.w3.org/2001/XMLSchema#string",
            },
          ],
        },
      ],
      null,
    ];
    const predicate = compileTestExpression({
      kind: "comparison",
      path: propertyPath(content),
      operator: "contains",
      value: { kind: "string", value: "Ada%_!" },
    });
    const result = await db
      .select({ matched: predicate })
      .from(sql`jsonb_array_elements(${JSON.stringify(documents)}::text::jsonb)
        with ordinality as candidate(document, position)`)
      .orderBy(sql`candidate.position`);
    assert.deepEqual(
      result.map(({ matched }) => matched),
      [true, false, false, false, false, false, false, true, false],
    );
    const query = new PgDialect().sqlToQuery(predicate);
    assert.ok(query.params.includes("%Ada!%!_!!%"));
    assert.ok(!query.sql.includes("Ada"));
  });
});

it("compares typed instants exactly, including offsets and adjacent nanoseconds", async () => {
  const datatype = "http://www.w3.org/2001/XMLSchema#dateTime";
  const stamp = (value: unknown, type: string = datatype) => [
    { [content]: [{ "@value": value, "@type": type }] },
  ];
  const documents = [
    stamp("2026-11-24T00:00:00.123456788Z"),
    stamp("2026-11-24T09:00:00.123456789+09:00"),
    stamp("2026-11-23T18:30:00.123456789-05:30", `${datatype}Stamp`),
    stamp("2026-11-24T00:00:00.123456790Z"),
    stamp("2026-02-29T00:00:00.123456789Z"),
    stamp("2026-11-24T00:00:00.123456789"),
    stamp("2026-11-24T00:00:00.123456789Z", "@json"),
    [{ [content]: [{ "@value": "2026-11-24T00:00:00.123456789Z" }] }],
    stamp(42),
    [],
  ];
  const cases = [
    ["=", [false, true, true, false]],
    ["<", [true, false, false, false]],
    ["<=", [true, true, true, false]],
    [">", [false, false, false, true]],
    [">=", [false, true, true, true]],
  ] as const;
  await Promise.all(
    cases.map(([operator, expected]) =>
      assertMatches(
        `.<${content}> ${operator} TIME "2026-11-24T00:00:00.123456789Z"`,
        documents,
        [...expected, false, false, false, false, false, false],
      ),
    ),
  );
});

it("composes Boolean predicates without requiring comparisons to match the same inline node", async () => {
  const first = `.<${object}>.<${content}> = "Ada"`;
  const second = `.<${object}>.<${content}> ~= "GRACE"`;
  const missing = `.<${content}> = <${actor}>`;
  const documents = [
    [
      {
        [object]: [
          { [content]: [{ "@value": "Ada" }] },
          {
            [content]: [{ "@value": "Grace Hopper" }],
          },
        ],
      },
    ],
    [{ [content]: [{ "@id": actor }] }],
    [],
  ];
  await assertMatches(`(${first} AND ${second}) OR ${missing}`, documents, [
    true,
    true,
    false,
  ]);
  await assertMatches(`NOT (${first} OR ${missing})`, documents, [
    false,
    false,
    true,
  ]);
});
