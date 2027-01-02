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
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import {
  DIAGNOSTIC_REASONS,
  type DiagnosticReason,
  type DocumentPreparationOptions,
  type FieldPath,
  describeDocument,
  prepareDocument,
  validateDocument,
} from "@drfed/models/document";
import {
  Object as APObject,
  Link,
  Mention,
  Question,
  getEntityTypeById,
} from "@fedify/vocab";
import { preloadedContexts } from "@fedify/vocab-runtime";
import jsonld from "@fedify/vocab-runtime/jsonld";

interface DraftFixture {
  readonly id: string;
  readonly input: unknown;
  readonly expected: {
    readonly complete: boolean;
    readonly diagnostics: readonly {
      readonly reason: DiagnosticReason;
      readonly path: FieldPath;
    }[];
    readonly changes?: readonly {
      readonly reason: string;
      readonly operation: string;
      readonly path: FieldPath;
      readonly before: unknown;
    }[];
    readonly normalizedDocument?: unknown;
  };
}

const { fixtures } = JSON.parse(
  await readFile(
    new URL(
      "../../../fixtures/document-validation/initial.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { fixtures: readonly DraftFixture[] };

const CONTEXT = "https://www.w3.org/ns/activitystreams";
const LIKE = {
  "@context": CONTEXT,
  type: "Like",
  actor: "https://example.com/alice",
  object: "https://example.com/posts/42",
};
const CREATION_OPTIONS: DocumentPreparationOptions = {
  authority: [{ allowed: true, path: [] }],
  serverOwnedFields: [
    { path: ["id"], value: "https://example.com/objects/new" },
    { path: ["attributedTo"], value: LIKE.actor },
    { path: ["published"], value: "2026-10-27T12:00:00Z" },
  ],
};

describe("validateDocument() supported document checks", () => {
  it("initializes bundled contexts lazily and caches only a successful initialization", async () => {
    await promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import assert from "node:assert/strict";
      import { preloadedContexts } from "@fedify/vocab-runtime";
      const standard = "https://www.w3.org/ns/activitystreams";
      const security = "https://w3id.org/security/v1";
      const originalStandard = structuredClone(preloadedContexts[standard]);
      const originalSecurity = structuredClone(preloadedContexts[security]);
      const unsupported = { "@id": "https://example.com/future", "@container": "@index" };
      preloadedContexts[security]["@context"].future = unsupported;

      // Import succeeds even when a dependency's bundled context is unsupported.
      const { validateDocument } = await import("@drfed/models/document");
      const document = { "@context": [standard, security], type: "Note" };
      assert.throws(() => validateDocument(document), /container form/);

      // A failed attempt must not retain even the first context's partial work.
      preloadedContexts[security] = originalSecurity;
      preloadedContexts[standard]["@context"].future = unsupported;
      assert.throws(() => validateDocument(document), /container form/);
      preloadedContexts[standard] = originalStandard;
      assert.deepEqual(validateDocument(document), { complete: true, diagnostics: [], changes: [] });
      assert.deepEqual(validateDocument({ ...document, "@context": standard }), { complete: true, diagnostics: [], changes: [] });

      // Once initialized, validation uses the successful cached tables.
      preloadedContexts[security]["@context"].future = unsupported;
      assert.deepEqual(validateDocument(document), { complete: true, diagnostics: [], changes: [] });
    `,
      ],
      { cwd: new URL(".", import.meta.url) },
    );
  });

  it("recognizes public Link classes separately from the entity registry", () => {
    for (const Type of [Link, Mention]) {
      assert.equal(getEntityTypeById(Type.typeId.href), undefined);
      for (const type of [Type.name, Type.typeId.href]) {
        const result = validateDocument({
          "@context": CONTEXT,
          type,
          href: "https://example.com/",
        });
        assert.equal(result.complete, true);
        assert.deepEqual(result.diagnostics, []);
      }
    }
  });

  it("keeps Link metadata unchanged and never fetches its target", (t) => {
    const fetch = t.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    const input = Object.freeze({
      "@context": CONTEXT,
      type: "Link",
      href: "https://example.com/",
      rel: Object.freeze(["alternate", "alternate"]),
      mediaType: "Text/HTML",
      hreflang: "EN-us",
    });
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(input, original);
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("detects preview cycles while allowing repeated Link values in separate branches", () => {
    const link: Record<string, unknown> = {
      type: "Link",
      href: "https://example.com/",
    };
    link.preview = link;
    const result = validateDocument({ ...LIKE, object: [link, link] });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "non_json_value", path: ["object", 0, "preview"] },
        { reason: "non_json_value", path: ["object", 1, "preview"] },
      ],
    );
  });

  for (const fixture of fixtures) {
    it(`matches the ${fixture.id} draft fixture`, () => {
      const original = structuredClone(fixture.input);
      const result = validateDocument(fixture.input);
      assert.equal(result.complete, fixture.expected.complete);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        fixture.expected.diagnostics,
      );
      for (const diagnostic of result.diagnostics) {
        assert.equal(
          diagnostic.category,
          DIAGNOSTIC_REASONS[diagnostic.reason].category,
        );
        assert.equal(
          diagnostic.severity,
          DIAGNOSTIC_REASONS[diagnostic.reason].severity,
        );
        assert.notEqual(diagnostic.message, "");
      }
      assert.deepEqual(
        result.changes.map(({ reason, operation, path, ...change }) => ({
          reason,
          operation,
          path,
          before: "before" in change ? change.before : undefined,
        })),
        fixture.expected.changes ?? [],
      );
      assert.deepEqual(
        result.normalizedDocument,
        fixture.expected.normalizedDocument,
      );
      assert.deepEqual(fixture.input, original);
    });
  }

  it("checks aliased nested values at original indexes without expanding away nulls", () => {
    const input = {
      "@context": [
        CONTEXT,
        { payload: { "@id": `${CONTEXT}#object`, "@type": "@id" } },
      ],
      type: "Undo",
      payload: [null, LIKE.object, 123, { type: "Like", payload: false }],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["payload", 2] },
        { reason: "invalid_value_shape", path: ["payload", 3, "payload"] },
      ],
    );
    assert.deepEqual(input, original);
  });

  it("resolves type/id aliases, prefixes, full IRIs, and language containers", () => {
    const input = {
      "@context": [
        CONTEXT,
        {
          v: { "@id": `${CONTEXT}#`, "@prefix": true },
          kind: "@type",
          identifier: "@id",
          title: "v:name",
          titles: { "@id": "v:name", "@container": "@language" },
        },
      ],
      kind: "v:Note",
      identifier: LIKE.object,
      title: "Title",
      titles: { en: "Title", ko: "제목" },
      [`${CONTEXT}#summary`]: "<p>Summary</p>",
      "v:content": "<p>Content</p>",
    };
    assert.deepEqual(validateDocument(input), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
    const invalid = validateDocument({
      ...input,
      identifier: 123,
      titles: { en: false },
    });
    assert.deepEqual(
      invalid.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["identifier"] },
        { reason: "invalid_value_shape", path: ["titles", "en"] },
      ],
    );
  });

  it("isolates nested alias overrides from their siblings", () => {
    const input = {
      "@context": [
        CONTEXT,
        { payload: { "@id": `${CONTEXT}#object`, "@type": "@id" } },
      ],
      type: "Undo",
      payload: [
        {
          "@context": {
            payload: { "@id": `${CONTEXT}#location`, "@type": "@id" },
          },
          type: "Arrive",
          payload: LIKE.object,
        },
        { type: "Like", payload: false },
        { type: "Arrive", payload: LIKE.object },
      ],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["payload", 1, "payload"] },
        { reason: "property_not_applicable", path: ["payload", 2, "payload"] },
      ],
    );
    assert.deepEqual(input, original);
  });

  it("counts functional aliases together without merging their original values", () => {
    const input = {
      "@context": [
        CONTEXT,
        { when: { "@id": `${CONTEXT}#published`, "@type": "xsd:dateTime" } },
      ],
      type: "Note",
      published: "2026-10-27T12:00:00Z",
      when: [null, "not-a-date"],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_multiplicity", path: ["published"] },
        { reason: "invalid_multiplicity", path: ["when"] },
        { reason: "invalid_datetime", path: ["when", 1] },
      ],
    );
    const single = validateDocument({
      ...input,
      published: null,
      when: [null, "2026-10-27T12:00:00Z"],
    });
    assert.deepEqual(single, { complete: true, diagnostics: [], changes: [] });
    assert.deepEqual(input, original);
  });

  it("keeps mismatched term coercion unsupported instead of inheriting it by IRI", () => {
    for (const [key, inline] of [
      ["payload", { payload: "as:object" }],
      ["as:object", {}],
      [`${CONTEXT}#object`, {}],
    ] as const) {
      const result = validateDocument({
        "@context": [CONTEXT, inline],
        type: "Like",
        [key]: LIKE.object,
      });
      assert.equal(result.complete, false);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "unsupported_value_form", path: [key] }],
      );
    }
  });

  it("warns about opaque custom properties and retains their raw data", () => {
    for (const inline of [
      {},
      { debugData: "https://example.com/ns#debugData" },
    ]) {
      const input = {
        "@context": [CONTEXT, inline],
        type: "Note",
        debugData: { value: [null, 123], type: "custom" },
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "extension_property_unchecked", path: ["debugData"] }],
      );
      assert.deepEqual(input, original);
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
    const known = validateDocument({
      "@context": CONTEXT,
      type: "Note",
      duration: "not-a-duration",
    });
    assert.equal(known.complete, false);
    assert.equal(known.diagnostics[0]?.reason, "unsupported_property");
  });

  it("treats null known unimplemented properties as absent without changing input", () => {
    const properties = [
      "tag",
      "inReplyTo",
      "url",
      "attachment",
      "replies",
      "icon",
      "image",
      "context",
      "source",
      "duration",
      "generator",
    ];
    const input = {
      "@context": [
        CONTEXT,
        { reply: { "@id": `${CONTEXT}#inReplyTo`, "@type": "@id" } },
      ],
      type: "Create",
      object: [
        {
          type: "Note",
          ...Object.fromEntries(properties.map((key) => [key, null])),
        },
        { type: "Note", reply: null },
      ],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
    assert.deepEqual(input, original);

    for (const value of [false, [], "https://example.com/reply"]) {
      const unsupported = validateDocument({
        ...input,
        object: [{ type: "Note", reply: value }],
      });
      assert.equal(unsupported.complete, false);
      assert.deepEqual(
        unsupported.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "unsupported_property", path: ["object", 0, "reply"] }],
      );
    }
  });

  it("preserves opaque nested extensions in independent successful previews", () => {
    const data = { type: "Custom", values: [[], null, { content: 123 }] };
    const input = {
      ...LIKE,
      object: { type: "Note", to: [], debugData: data },
      debugData: data,
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.ok(
      result.diagnostics.every(({ severity }) => severity === "warning"),
    );
    assert.deepEqual(
      result.diagnostics
        .filter(({ reason }) => reason === "extension_property_unchecked")
        .map(({ path }) => path),
      [["debugData"], ["object", "debugData"]],
    );
    assert.deepEqual(result.normalizedDocument, {
      ...input,
      object: { type: "Note", debugData: data },
    });
    assert.notEqual(result.normalizedDocument!.debugData, data);
    assert.deepEqual(input, original);
    const invalid = validateDocument({ ...input, actor: false });
    assert.ok(
      invalid.diagnostics.some(
        ({ reason }) => reason === "invalid_value_shape",
      ),
    );
    assert.equal(invalid.normalizedDocument, undefined);
  });

  it("rejects non-JSON opaque data without invoking getters or creating previews", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    let getterCalls = 0;
    const accessor = {
      get value() {
        getterCalls += 1;
        return true;
      },
    };
    for (const debugData of [
      cyclic,
      accessor,
      { value: undefined },
      [NaN],
      new Date(),
    ]) {
      const result = validateDocument({ ...LIKE, to: [], debugData });
      assert.ok(
        result.diagnostics.some(({ reason }) => reason === "non_json_value"),
      );
      assert.equal(result.normalizedDocument, undefined);
      assert.deepEqual(result.changes, []);
    }
    assert.equal(getterCalls, 0);
  });

  it("keeps JSON-LD keywords and incompatible standard aliases blocking", () => {
    for (const input of [
      { ...LIKE, "@graph": [] },
      {
        ...LIKE,
        "@context": [
          CONTEXT,
          { payload: { "@id": "as:object", "@container": "@list" } },
        ],
        payload: [],
      },
    ]) {
      const result = validateDocument(input);
      assert.equal(result.complete, false);
      assert.ok(
        result.diagnostics.some(({ severity }) => severity === "error"),
      );
    }
  });

  it("uses allowlisted bundled contexts without fetching context or resource URLs", (t) => {
    const fetch = t.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected fetch");
    });
    for (const declaration of [
      CONTEXT,
      [CONTEXT],
      [CONTEXT, "https://w3id.org/security/v1"],
    ]) {
      assert.deepEqual(validateDocument({ ...LIKE, "@context": declaration }), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
    }
    const blocked = validateDocument({
      ...LIKE,
      "@context": [CONTEXT, "https://remote.example/context"],
    });
    assert.equal(blocked.complete, false);
    assert.deepEqual(
      blocked.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "context_unavailable_offline", path: ["@context", 1] }],
    );
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("distinguishes malformed inline contexts from unsupported JSON-LD features", () => {
    for (const [inline, reason, suffix] of [
      [{ "": "https://example.com/extension" }, "invalid_context", ""],
      [{ bad: { "@id": 123 } }, "invalid_context", "bad"],
      [{ bad: "@graph" }, "unsupported_context_form", "bad"],
      [{ "as:object": "as:target" }, "unsupported_context_form", "as:object"],
      [
        { bad: { "@id": "@id", "@type": "@id" } },
        "unsupported_context_form",
        "bad",
      ],
      [
        {
          bad: { "@id": "as:name", "@container": "@language", "@type": "@id" },
        },
        "unsupported_context_form",
        "bad",
      ],
      [
        { bad: { "@id": "as:object", "@context": {} } },
        "unsupported_context_form",
        "bad",
      ],
      [{ "@language": "en" }, "unsupported_context_form", "@language"],
      [
        { "@base": "https://example.com/" },
        "unsupported_context_form",
        "@base",
      ],
      [
        { bad: { "@id": "as:object", "@type": "@json" } },
        "unsupported_context_form",
        "bad",
      ],
      [
        { object: { "@id": "as:target", "@type": "@id" } },
        "unsupported_context_form",
        "object",
      ],
    ] as const) {
      const result = validateDocument({
        ...LIKE,
        "@context": [CONTEXT, inline],
      });
      assert.deepEqual(
        result.diagnostics.map(({ reason: actual, path }) => ({
          reason: actual,
          path,
        })),
        [{ reason, path: ["@context", 1, suffix] }],
      );
    }
    const cyclic = validateDocument({
      ...LIKE,
      "@context": [CONTEXT, { a: "b", b: "a" }],
    });
    assert.ok(
      cyclic.diagnostics.every(({ reason }) => reason === "invalid_context"),
    );
    assert.deepEqual(
      cyclic.diagnostics.map(({ path }) => path),
      [
        ["@context", 1, "a"],
        ["@context", 1, "b"],
      ],
    );
  });

  it("rejects malformed absolute context IRIs before parsing can escape them", () => {
    for (const character of [
      " ",
      "\t",
      "\n",
      "\u0000",
      "\u007f",
      "\u0080",
      "<",
      ">",
      '"',
      "{",
      "}",
      "|",
      "\\",
      "^",
      "`",
    ]) {
      for (const inline of [
        { custom: `https://example.com/a${character}b` },
        { ns: "https://example.com/", custom: `ns:a${character}b` },
      ]) {
        const input = { ...LIKE, "@context": [CONTEXT, inline] };
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, true);
        assert.ok(
          result.diagnostics.some(
            ({ reason, path }) =>
              reason === "invalid_context" &&
              JSON.stringify(path) ===
                JSON.stringify(["@context", 1, "custom"]),
          ),
        );
        assert.deepEqual(input, original);
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
      }
    }
  });

  it("checks language value objects in opaque extensions at original nested paths", () => {
    for (const value of [123, false, [], {}]) {
      const input = {
        ...LIKE,
        object: {
          type: "Note",
          custom: [{ data: { "@value": value, "@language": "en" } }],
        },
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [
          {
            reason: "extension_property_unchecked",
            path: ["object", "custom"],
          },
          {
            reason: "invalid_value_shape",
            path: ["object", "custom", 0, "data", "@value"],
          },
        ],
      );
      assert.deepEqual(input, original);
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
    const invalidLanguage = validateDocument({
      ...LIKE,
      custom: { "@value": "Hello", "@language": 123 },
    });
    assert.ok(
      invalidLanguage.diagnostics.some(
        ({ reason, path }) =>
          reason === "invalid_value_shape" &&
          JSON.stringify(path) === JSON.stringify(["custom", "@language"]),
      ),
    );
  });

  it("rejects malformed explicit identifiers and types in opaque nested values", async () => {
    for (const [keyword, value, suffix] of [
      ["@id", 5, []],
      ["@id", null, []],
      ["@id", [], []],
      ["@id", {}, []],
      ["@type", 5, []],
      ["@type", null, []],
      ["@type", {}, []],
      ["@type", ["https://example.com/Type", 5], [1]],
    ] as const) {
      const input = {
        ...LIKE,
        to: [],
        object: { type: "Note", custom: [{ data: { [keyword]: value } }] },
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics
          .filter(({ severity }) => severity === "error")
          .map(({ reason, path }) => ({ reason, path })),
        [
          {
            reason: "invalid_value_shape",
            path: ["object", "custom", 0, "data", keyword, ...suffix],
          },
        ],
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
      assert.deepEqual(input, original);
    }
    await Promise.all(
      ["@id", "@type"].map((keyword) =>
        assert.rejects(
          APObject.fromJsonLd(
            {
              "@context": [CONTEXT, { custom: "https://example.com/custom" }],
              type: "Note",
              custom: { [keyword]: 5 },
            },
            {
              contextLoader: (url) => {
                assert.equal(url, CONTEXT);
                return Promise.resolve({
                  contextUrl: null,
                  documentUrl: url,
                  document: structuredClone(preloadedContexts[url]),
                });
              },
            },
          ),
          { name: "jsonld.SyntaxError" },
        ),
      ),
    );
  });

  it("preserves supported opaque keyword forms in independent previews", async () => {
    const previews: unknown[] = [];
    for (const custom of [
      { "@id": "https://example.com/node" },
      { "@type": "https://example.com/Type" },
      { "@type": ["https://example.com/Type", "https://example.com/Other"] },
      { "@type": [] },
      { "@value": 1 },
      { "@list": [{ "@value": 1 }, { "@id": "https://example.com/node" }] },
      {
        "@type": "@json",
        "@value": {
          "@id": 5,
          "@type": null,
          nested: [{ "@id": null, "@language": 123, "@value": 5 }],
        },
      },
      { "@type": ["@json"], "@value": { "@id": 5, "@type": {} } },
    ]) {
      const input = {
        "@context": [CONTEXT, { custom: "https://example.com/custom" }],
        type: "Note",
        to: [],
        custom,
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.ok(
        result.diagnostics.every(({ severity }) => severity === "warning"),
      );
      assert.deepEqual(result.normalizedDocument?.custom, custom);
      assert.notEqual(result.normalizedDocument?.custom, custom);
      assert.deepEqual(input, original);
      previews.push(result.normalizedDocument);
    }
    await Promise.all(
      previews.map((preview) =>
        APObject.fromJsonLd(preview, {
          contextLoader: (url) => {
            assert.equal(url, CONTEXT);
            return Promise.resolve({
              contextUrl: null,
              documentUrl: url,
              document: structuredClone(preloadedContexts[url]),
            });
          },
        }),
      ),
    );
  });

  it("retains JSON-safety checks inside opaque JSON literals and type arrays", () => {
    const cyclic: Record<string, unknown> = { "@id": 5 };
    cyclic.self = cyclic;
    let evaluated = false;
    const accessor = Object.defineProperty({}, "@id", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    const types = ["https://example.com/Type"];
    Object.defineProperty(types, "0", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    for (const custom of [
      { "@type": "@json", "@value": cyclic },
      { "@type": "@json", "@value": accessor },
      { "@type": types },
    ]) {
      const result = validateDocument({ ...LIKE, custom, to: [] });
      assert.ok(
        result.diagnostics.some(({ reason }) => reason === "non_json_value"),
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
    assert.equal(evaluated, false);
  });

  it("preserves safe language extensions and escaped context IRIs in previews", async () => {
    const input = {
      ...LIKE,
      "@context": [CONTEXT, { custom: "https://example.com/a%20b" }],
      to: [],
      custom: [
        { "@value": "Hello", "@language": "en" },
        { "@value": null, "@language": "en" },
        { "@value": false, "@language": null },
      ],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.ok(
      result.diagnostics.every(({ severity }) => severity === "warning"),
    );
    assert.deepEqual(result.normalizedDocument?.custom, input.custom);
    assert.notEqual(result.normalizedDocument?.custom, input.custom);
    assert.deepEqual(input, original);
    // Fedify can parse this JSON-LD; preservation here belongs to our preview.
    await APObject.fromJsonLd(input, {
      contextLoader: (url) =>
        Promise.resolve({
          contextUrl: null,
          documentUrl: url,
          document: structuredClone(preloadedContexts[url]),
        }),
    });
  });

  it("never invokes context or term-definition accessors", () => {
    let evaluated = false;
    const definition = Object.defineProperty({}, "@id", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    const result = validateDocument({
      ...LIKE,
      "@context": [CONTEXT, { payload: definition }],
    });
    assert.equal(evaluated, false);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "non_json_value", path: ["@context", 1, "payload", "@id"] }],
    );
  });

  it("uses original addressing aliases in normalized previews and change paths", () => {
    const input = {
      "@context": [
        CONTEXT,
        {
          recipients: { "@id": "as:to", "@type": "@id" },
          payload: { "@id": "as:object", "@type": "@id" },
        },
      ],
      type: "Create",
      recipients: [],
      payload: { type: "Note", recipients: [] },
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ path }) => path),
      [["payload", "recipients"], ["recipients"]],
    );
    assert.deepEqual(
      result.changes.map(({ path }) => path),
      [["payload", "recipients"], ["recipients"]],
    );
    assert.deepEqual(result.normalizedDocument, {
      "@context": input["@context"],
      type: "Create",
      payload: { type: "Note" },
    });
    assert.deepEqual(input, original);
  });

  it("matches Fedify expansion for the admitted forward-prefix profile while retaining source paths", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected fetch");
    });
    const bundled = structuredClone(preloadedContexts[CONTEXT]);
    const input = {
      "@context": [
        CONTEXT,
        { payload: { "@id": "z:object", "@type": "@id" }, z: `${CONTEXT}#` },
      ],
      type: "z:Like",
      payload: [null, 123, { type: "Like", payload: false }],
    };
    const original = structuredClone(input);
    const expanded = await jsonld.expand(input, {
      documentLoader: (url: string) => {
        assert.equal(url, CONTEXT);
        return Promise.resolve({
          contextUrl: null,
          documentUrl: url,
          document: structuredClone(preloadedContexts[CONTEXT]),
        });
      },
    });
    assert.deepEqual(expanded, [
      {
        "@type": [`${CONTEXT}#Like`],
        [`${CONTEXT}#object`]: [
          { "@value": 123 },
          {
            "@type": [`${CONTEXT}#Like`],
            [`${CONTEXT}#object`]: [{ "@value": false }],
          },
        ],
      },
    ]);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["payload", 1] },
        { reason: "invalid_value_shape", path: ["payload", 2, "payload"] },
      ],
    );
    assert.deepEqual(preloadedContexts[CONTEXT], bundled);
    assert.deepEqual(input, original);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("checks all timestamp properties with ActivityStreams calendar and lexical rules", () => {
    for (const property of ["published", "updated", "startTime", "endTime"]) {
      for (const value of [
        "2024-02-29T12:34:00Z",
        "2026-10-27T12:34:56.123456789+05:30",
        null,
        [null],
      ]) {
        assert.deepEqual(
          validateDocument({
            "@context": CONTEXT,
            type: "Note",
            [property]: value,
          }),
          { complete: true, diagnostics: [], changes: [] },
        );
      }
      for (const value of [
        "2024-02-29T12:34Z",
        "2024-02-29T12:34.5-00:00",
        "2026-10-27T12:34:56.1234567891+05:30",
      ]) {
        const input = Object.freeze({
          "@context": CONTEXT,
          type: "Note",
          [property]: Object.freeze([null, value]),
        });
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, false);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [{ reason: "unsupported_value_form", path: [property, 1] }],
        );
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
        assert.deepEqual(input, original);
      }
      for (const value of [
        "2023-02-29T12:34Z",
        "2024-02-30T12:34Z",
        "2026-13-01T12:34Z",
        "2026-01-01T24:00Z",
        "2026-01-01T12:60Z",
        "2026-01-01T12:34+24:00",
        "2026-01-01t12:34Z",
        "2026-01-01T12:34z",
        "2026-01-01T12:34",
        "2026-01-01",
      ]) {
        const result = validateDocument({
          "@context": CONTEXT,
          type: "Note",
          [property]: [null, value],
        });
        assert.equal(result.complete, true);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [{ reason: "invalid_datetime", path: [property, 1] }],
        );
      }
    }
    const leap = validateDocument({
      "@context": CONTEXT,
      type: "Note",
      published: "2016-12-31T23:59:60Z",
    });
    assert.equal(leap.complete, false);
    assert.equal(leap.diagnostics[0]?.reason, "unsupported_value_form");
  });

  it("preserves supported timestamp precision through Fedify parsing", async () => {
    await Promise.all(
      [
        "2024-02-29T12:34:00Z",
        "2024-02-29T12:34:56.1-00:00",
        "2024-02-29T12:34:56.123456789+05:30",
      ].map(async (published) => {
        const input = { "@context": CONTEXT, type: "Note", published };
        assert.deepEqual(validateDocument(input).diagnostics, []);
        const parsed = await APObject.fromJsonLd(input, {
          contextLoader: (url) => {
            assert.equal(url, CONTEXT);
            return Promise.resolve({
              contextUrl: null,
              documentUrl: url,
              document: structuredClone(preloadedContexts[CONTEXT]),
            });
          },
        });
        assert.equal(
          parsed.published?.epochNanoseconds,
          Temporal.Instant.from(published).epochNanoseconds,
        );
      }),
    );
  });

  it("checks functional values and preserves scalar, list, and null-entry paths", () => {
    for (const [type, property, value] of [
      ["Link", "href", LIKE.object],
      ["Link", "width", 0],
      ["Link", "height", 1],
      ["Link", "mediaType", "text/html"],
      ["Link", "hreflang", "en"],
      ["Collection", "totalItems", 2],
      ["OrderedCollectionPage", "startIndex", 0],
      ["CollectionPage", "next", { type: "CollectionPage" }],
      ["Person", "inbox", { type: "OrderedCollection" }],
    ] as const) {
      const input = { "@context": CONTEXT, type, [property]: [null, value] };
      const original = structuredClone(input);
      assert.deepEqual(validateDocument(input), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
      assert.deepEqual(input, original);
      const repeated = validateDocument({
        ...input,
        [property]: [value, null, value],
      });
      assert.equal(repeated.complete, true);
      assert.deepEqual(
        repeated.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "invalid_multiplicity", path: [property] }],
      );
    }
  });

  it("rejects identifier arrays containing values at their original property paths", () => {
    for (const property of ["id", "@id", "identity"]) {
      for (const value of [
        [LIKE.object],
        [null, LIKE.object],
        [LIKE.object, LIKE.object],
      ]) {
        const input = {
          ...LIKE,
          "@context": [CONTEXT, { identity: "@id" }],
          [property]: value,
        };
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, true);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [{ reason: "invalid_value_shape", path: [property] }],
        );
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
        assert.deepEqual(input, original);
      }
    }
  });

  it("proposes omission of absent identifiers at original nested alias paths", async () => {
    const previews: unknown[] = [];
    for (const property of ["id", "@id", "identity"]) {
      for (const value of [null, [], [null], [null, null]]) {
        const input = {
          ...LIKE,
          "@context": [CONTEXT, { identity: "@id" }],
          object: [{ type: "Note", [property]: value }],
        };
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, true);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [
            {
              reason:
                Array.isArray(value) && value.length === 0
                  ? "empty_property_list"
                  : "absent_identifier",
              path: ["object", 0, property],
            },
          ],
        );
        assert.ok(
          result.diagnostics.every(({ severity }) => severity === "warning"),
        );
        assert.deepEqual(
          result.changes.map((change) => ({
            operation: change.operation,
            path: change.path,
            before: "before" in change ? change.before : undefined,
          })),
          [
            {
              operation: "remove",
              path: ["object", 0, property],
              before: value,
            },
          ],
        );
        assert.deepEqual(result.normalizedDocument, {
          ...input,
          object: [{ type: "Note" }],
        });
        assert.deepEqual(input, original);
        previews.push(result.normalizedDocument);
      }
    }
    await Promise.all(
      previews.map((preview) =>
        APObject.fromJsonLd(preview, {
          documentLoader: (url) => {
            assert.equal(url, CONTEXT);
            return Promise.resolve({
              contextUrl: null,
              documentUrl: url,
              document: structuredClone(preloadedContexts[url]),
            });
          },
        }),
      ),
    );
  });

  it("does not read identifier-array accessors or omit sparse identifier arrays", () => {
    let evaluated = false;
    const accessor = [null];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get() {
        evaluated = true;
        return null;
      },
    });
    const sparse = [null];
    sparse.length = 2;
    for (const id of [accessor, sparse]) {
      const result = validateDocument({ ...LIKE, id });
      assert.ok(
        result.diagnostics.some(({ reason }) => reason === "non_json_value"),
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
    assert.equal(evaluated, false);
  });

  it("checks actor usernames without adding actor requirements or applying them to other types", () => {
    for (const type of [
      "Application",
      "Group",
      "Organization",
      "Person",
      "Service",
    ]) {
      assert.deepEqual(
        validateDocument({
          "@context": CONTEXT,
          type,
          preferredUsername: [null, "alice"],
        }),
        { complete: true, diagnostics: [], changes: [] },
      );
      const result = validateDocument({
        ...LIKE,
        actor: { type, preferredUsername: false },
      });
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [
          {
            reason: "invalid_value_shape",
            path: ["actor", "preferredUsername"],
          },
        ],
      );
    }
    for (const type of ["Note", "Link"]) {
      const result = validateDocument({
        "@context": CONTEXT,
        type,
        preferredUsername: "alice",
      });
      assert.equal(result.complete, false);
      assert.equal(result.diagnostics[0]?.reason, "unsupported_property");
    }
  });

  it("reports text-value attributes and language-map accessors without invoking them", () => {
    let evaluated = false;
    const map = Object.defineProperty({}, "en", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    const result = validateDocument({
      ...LIKE,
      object: {
        type: "Note",
        contentMap: map,
        name: [null, { "@value": 123, "@language": false }],
        summary: [{ "@value": "Text", "@direction": "rtl" }],
      },
    });
    assert.equal(evaluated, false);
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "non_json_value", path: ["object", "contentMap", "en"] },
        {
          reason: "invalid_value_shape",
          path: ["object", "name", 1, "@language"],
        },
        {
          reason: "invalid_value_shape",
          path: ["object", "name", 1, "@value"],
        },
        {
          reason: "unsupported_value_form",
          path: ["object", "summary", 0, "@direction"],
        },
      ],
    );
  });

  it("proposes omission for empty arrays across supported property families", () => {
    const cases = [
      [
        "Note",
        [
          "id",
          "name",
          "nameMap",
          "summary",
          "summaryMap",
          "content",
          "contentMap",
          "published",
          "updated",
          "startTime",
          "endTime",
          "mediaType",
          "attributedTo",
          "preview",
          "location",
          "to",
          "cc",
          "bto",
          "bcc",
          "audience",
        ],
      ],
      ["Like", ["actor", "object", "target", "origin", "result", "instrument"]],
      [
        "Person",
        [
          "preferredUsername",
          "inbox",
          "outbox",
          "following",
          "followers",
          "liked",
        ],
      ],
      [
        "OrderedCollectionPage",
        [
          "items",
          "orderedItems",
          "totalItems",
          "startIndex",
          "current",
          "first",
          "last",
          "next",
          "prev",
          "partOf",
        ],
      ],
      [
        "Link",
        [
          "id",
          "name",
          "nameMap",
          "href",
          "hreflang",
          "rel",
          "mediaType",
          "width",
          "height",
          "preview",
        ],
      ],
    ] as const;
    for (const [type, properties] of cases) {
      for (const property of properties) {
        const input = Object.freeze({
          "@context": CONTEXT,
          type,
          [property]: Object.freeze([]),
        });
        const result = validateDocument(input);
        assert.equal(result.complete, true, `${type}.${property}`);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path, severity }) => ({
            reason,
            path,
            severity,
          })),
          [
            {
              reason: "empty_property_list",
              path: [property],
              severity: "warning",
            },
          ],
          `${type}.${property}`,
        );
        assert.deepEqual(
          result.changes.map((change) => {
            assert.equal(change.operation, "remove");
            assert.ok("before" in change);
            const { reason, operation, path, before } = change;
            return { reason, operation, path, before };
          }),
          [
            {
              reason: "omit_empty_property_list",
              operation: "remove",
              path: [property],
              before: [],
            },
          ],
        );
        assert.deepEqual(result.normalizedDocument, {
          "@context": CONTEXT,
          type,
        });
        assert.deepEqual(input[property], []);
        assert.deepEqual(validateDocument(result.normalizedDocument), {
          complete: true,
          diagnostics: [],
          changes: [],
        });
      }
    }
  });

  it("uses original nested alias paths for empty-property changes and retains custom arrays", () => {
    const input = {
      ...LIKE,
      "@context": [
        CONTEXT,
        { title: "as:name", payload: { "@id": "as:object", "@type": "@id" } },
      ],
      object: [{ type: "Like", title: [], payload: [], custom: [] }],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.changes.map(({ path }) => path),
      [
        ["object", 0, "payload"],
        ["object", 0, "title"],
      ],
    );
    assert.deepEqual(result.normalizedDocument, {
      ...input,
      object: [{ type: "Like", custom: [] }],
    });
    assert.deepEqual(input, original);
  });

  it("does not omit malformed empty arrays, type/context declarations, or unsupported fields", () => {
    let evaluated = false;
    const accessor: unknown[] = [];
    Object.defineProperty(accessor, "extra", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    const symbol: unknown[] = [];
    Object.defineProperty(symbol, Symbol("extra"), { value: true });
    for (const value of [
      Object.assign([], { extra: true }),
      accessor,
      symbol,
    ]) {
      const result = validateDocument({ ...LIKE, object: value });
      assert.ok(
        result.diagnostics.some(({ reason }) => reason === "non_json_value"),
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
    assert.equal(evaluated, false);
    for (const input of [
      { ...LIKE, type: [] },
      { ...LIKE, "@context": [] },
      { ...LIKE, duration: [] },
      { "@context": CONTEXT, type: "Link", content: [] },
    ]) {
      const result = validateDocument(input);
      assert.ok(
        result.diagnostics.some(({ severity }) => severity === "error"),
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
  });

  it("preserves addressing values and proposes nested empty-list omission in an independent preview", (t) => {
    const fetch = t.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    const recipients = Object.freeze([null, LIKE.actor, LIKE.actor]);
    const object = Object.freeze({
      type: "Note",
      to: Object.freeze([]),
      cc: recipients,
    });
    const input = Object.freeze({
      ...LIKE,
      bcc: Object.freeze([]),
      object: Object.freeze([object]),
    });
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.ok(
      result.diagnostics.every(({ severity }) => severity === "warning"),
    );
    assert.deepEqual(
      result.changes.map(({ reason, operation, path }) => ({
        reason,
        operation,
        path,
      })),
      [
        {
          reason: "omit_empty_property_list",
          operation: "remove",
          path: ["bcc"],
        },
        {
          reason: "omit_empty_property_list",
          operation: "remove",
          path: ["object", 0, "to"],
        },
      ],
    );
    assert.deepEqual(result.normalizedDocument, {
      ...LIKE,
      object: [{ type: "Note", cc: [null, LIKE.actor, LIKE.actor] }],
    });
    assert.deepEqual(input, original);
    const previewObject = (
      result.normalizedDocument!.object as { cc: unknown[] }[]
    )[0]!;
    previewObject.cc.push("https://example.com/bob");
    assert.deepEqual(input, original);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("withholds normalization when there are errors, unsupported fields, or truncated findings", () => {
    for (const fields of [
      { object: 123 },
      { duration: "PT1H" },
      { actor: Array(110).fill(false) },
    ]) {
      const result = validateDocument({ ...LIKE, to: [], ...fields });
      assert.equal(result.normalizedDocument, undefined);
      assert.deepEqual(result.changes, []);
    }
    for (const property of ["to", "cc", "bto", "bcc", "audience"]) {
      const result = validateDocument({
        "@context": CONTEXT,
        type: "Link",
        [property]: [],
      });
      assert.equal(result.complete, true);
      assert.equal(result.diagnostics[0]?.reason, "property_not_applicable");
    }
  });

  it("creates an omission preview within the nesting limit", () => {
    let input: Record<string, unknown> = { type: "Note", to: [] };
    for (let index = 0; index < 63; index += 1) {
      input = { type: "Create", object: input };
    }
    input["@context"] = CONTEXT;
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.changes[0]?.path.length, 64);
    let preview = result.normalizedDocument!;
    for (let index = 0; index < 63; index += 1) {
      preview = preview.object as typeof preview;
    }
    assert.deepEqual(preview, { type: "Note" });
  });

  it("rejects non-object roots without throwing", () => {
    for (const value of [null, [], true, "Like"]) {
      const result = validateDocument(value);
      assert.equal(result.complete, true);
      assert.equal(result.diagnostics[0]?.reason, "invalid_document_root");
      assert.deepEqual(result.diagnostics[0]?.path, []);
    }
  });

  it("keeps optional fields optional and supports null as absence", () => {
    assert.deepEqual(
      validateDocument({ "@context": CONTEXT, type: "Like", object: null }),
      {
        complete: true,
        diagnostics: [],
        changes: [],
      },
    );
  });

  it("distinguishes non-JSON roots from malformed document roots", () => {
    for (const value of [undefined, NaN, Infinity, 1n, Symbol("value")]) {
      const result = validateDocument(value);
      assert.equal(result.complete, true);
      assert.equal(result.diagnostics[0]?.reason, "non_json_value");
      assert.deepEqual(result.diagnostics[0]?.path, []);
    }
  });

  it("reports independent shape errors in source-key order", () => {
    const result = validateDocument({ ...LIKE, object: 123, actor: false });
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["actor"] },
        { reason: "invalid_value_shape", path: ["object"] },
      ],
    );
    assert.equal(result.complete, true);
  });

  it("does not claim coverage of unimplemented fields or nested values", () => {
    for (const input of [
      { ...LIKE, duration: "PT1H" },
      { ...LIKE, object: { type: "Page", content: "Hello" } },
      { ...LIKE, type: "Page" },
      { ...LIKE, type: ["Like", "https://example.com/CustomLike"] },
    ]) {
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, false);
      assert.ok(
        result.diagnostics.some(({ category }) => category === "support"),
      );
      assert.deepEqual(input, original);
    }
  });

  it("blocks an unavailable context without fetching or guessing property meanings", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    const result = validateDocument({
      ...LIKE,
      "@context": "https://remote.example/context",
      object: 123,
    });
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "context_unavailable_offline", path: ["@context"] }],
    );
  });

  it("preserves reference order and duplicates without fetching list entries", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    const input = Object.freeze({
      ...LIKE,
      actor: Object.freeze([LIKE.actor, "https://example.com/bob", LIKE.actor]),
      object: Object.freeze([
        LIKE.object,
        "https://example.com/posts/43",
        LIKE.object,
      ]),
    });
    const original = structuredClone(input);
    assert.deepEqual(validateDocument(input), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
    assert.deepEqual(input, original);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("reports independent actor and object list failures at their original indexes", () => {
    const result = validateDocument({
      ...LIKE,
      actor: [LIKE.actor, false],
      object: [123, LIKE.object, "https://example.com/not valid"],
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["actor", 1] },
        { reason: "invalid_value_shape", path: ["object", 0] },
        { reason: "invalid_iri", path: ["object", 2] },
      ],
    );
  });

  it("checks reference siblings while reporting unimplemented list entries", () => {
    const result = validateDocument({
      ...LIKE,
      object: [LIKE.object, { type: "Page", content: "Hello" }, 123],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "unsupported_type", path: ["object", 1, "type"] },
        { reason: "invalid_value_shape", path: ["object", 2] },
      ],
    );
  });

  it("checks embedded Notes at original list paths and preserves all input", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    const input = Object.freeze({
      ...LIKE,
      type: "Create",
      object: Object.freeze([
        LIKE.object,
        Object.freeze({
          type: `${CONTEXT}#Note`,
          id: LIKE.object,
          attributedTo: Object.freeze([LIKE.actor, false]),
          content: 123,
        }),
        Object.freeze({ type: "Note", content: "" }),
        LIKE.object,
      ]),
    });
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "invalid_value_shape",
          path: ["object", 1, "attributedTo", 1],
        },
        { reason: "invalid_value_shape", path: ["object", 1, "content"] },
      ],
    );
    assert.deepEqual(input, original);
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
  });

  it("supports standalone Notes and optional or empty content", () => {
    for (const content of [undefined, null, "", "<p>Hello</p>"]) {
      const result = validateDocument({
        "@context": CONTEXT,
        type: "Note",
        ...(content === undefined ? {} : { content }),
      });
      assert.deepEqual(result, {
        complete: true,
        diagnostics: [],
        changes: [],
      });
    }
    assert.equal(
      validateDocument({ ...LIKE, object: { type: "Note" } }).complete,
      true,
    );
    assert.equal(
      validateDocument({ ...LIKE, type: `${CONTEXT}#Create` }).complete,
      true,
    );
  });

  it("blocks an unknown nested context but still checks sibling objects", () => {
    const result = validateDocument({
      ...LIKE,
      type: "Create",
      object: [
        {
          "@context": "https://remote.example/context",
          type: "Note",
          content: 123,
        },
        { type: "Note", content: false },
      ],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "context_unavailable_offline",
          path: ["object", 0, "@context"],
        },
        { reason: "invalid_value_shape", path: ["object", 1, "content"] },
      ],
    );
  });

  it("requires the language-map property name for an untagged language object", () => {
    for (const content of [{ en: "Hello" }]) {
      const result = validateDocument({
        ...LIKE,
        object: { type: "Note", content },
      });
      assert.equal(result.complete, false);
      assert.equal(result.diagnostics[0]?.reason, "unsupported_value_form");
      assert.deepEqual(result.diagnostics[0]?.path, ["object", "content"]);
    }
    const result = validateDocument({
      ...LIKE,
      object: { type: "Note", name: "Hello" },
    });
    assert.equal(result.complete, true);
    assert.deepEqual(result.diagnostics, []);
  });

  it("does not invoke embedded object getters", () => {
    let evaluated = false;
    const result = validateDocument({
      ...LIKE,
      object: {
        type: "Note",
        get content() {
          evaluated = true;
          throw new Error("Do not invoke input accessors");
        },
      },
    });
    assert.equal(evaluated, false);
    assert.equal(result.diagnostics[0]?.reason, "non_json_value");
    assert.deepEqual(result.diagnostics[0]?.path, ["object", "content"]);
  });

  it("shares the diagnostic cap across embedded Notes", () => {
    const result = validateDocument({
      ...LIKE,
      object: Array.from({ length: 110 }, () => ({
        type: "Note",
        content: 123,
      })),
    });
    assert.equal(result.complete, false);
    assert.equal(result.diagnostics.length, 100);
    assert.equal(result.diagnostics.at(-1)?.reason, "diagnostic_limit_reached");
    assert.deepEqual(result.diagnostics[0]?.path, ["object", 0, "content"]);
  });

  it("checks nested activities depth first, preserving list and property paths", () => {
    const input = {
      "@context": CONTEXT,
      type: `${CONTEXT}#Accept`,
      actor: false,
      object: [
        {
          type: "Undo",
          actor: LIKE.actor,
          object: { type: `${CONTEXT}#Like`, object: 123 },
          published: "2026-10-26T00:00:00Z",
        },
        456,
        { type: `${CONTEXT}#Follow`, actor: false, object: LIKE.actor },
      ],
      published: "2026-10-26T00:00:00Z",
    };
    const original = structuredClone(input);
    const expected = [
      { reason: "invalid_value_shape", path: ["actor"] },
      {
        reason: "invalid_value_shape",
        path: ["object", 0, "object", "object"],
      },
      { reason: "invalid_value_shape", path: ["object", 1] },
      { reason: "invalid_value_shape", path: ["object", 2, "actor"] },
    ];
    for (let index = 0; index < 2; index += 1) {
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        expected,
      );
    }
    assert.deepEqual(input, original);
  });

  it("keeps nested activity references offline without requiring embedded objects", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    for (const type of ["Undo", "Accept", "Follow"]) {
      assert.deepEqual(validateDocument({ ...LIKE, type }), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
    }
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("blocks a nested activity context without skipping later siblings", () => {
    const result = validateDocument({
      ...LIKE,
      type: "Undo",
      object: [
        {
          "@context": "https://remote.example/context",
          type: "Like",
          object: 123,
        },
        { type: "Follow", actor: false },
      ],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "context_unavailable_offline",
          path: ["object", 0, "@context"],
        },
        { reason: "invalid_value_shape", path: ["object", 1, "actor"] },
      ],
    );
  });

  it("reports cycles without rejecting shared objects in separate branches", () => {
    const cyclic: Record<string, unknown> = {
      "@context": CONTEXT,
      type: "Undo",
    };
    cyclic.object = cyclic;
    const cycle = validateDocument(cyclic);
    assert.equal(cycle.complete, true);
    assert.deepEqual(
      cycle.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "non_json_value", path: ["object"] }],
    );
    const shared = Object.freeze({ type: "Follow", actor: false });
    const result = validateDocument({
      ...LIKE,
      type: "Accept",
      object: [shared, shared],
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["object", 0, "actor"] },
        { reason: "invalid_value_shape", path: ["object", 1, "actor"] },
      ],
    );
  });

  it("bounds embedded document paths at 64 segments including list indexes", () => {
    for (const depth of [64, 65]) {
      for (const list of [false, true]) {
        let input: Record<string, unknown> = { type: "Note" };
        for (let index = 0; index < depth - (list ? 2 : 0); index += 1) {
          input = { type: "Create", object: input };
        }
        if (list) input = { type: "Create", object: [input] };
        input["@context"] = CONTEXT;
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, depth === 64);
        assert.deepEqual(
          result.diagnostics.map(({ reason, category, path }) => ({
            reason,
            category,
            path,
          })),
          depth === 64
            ? []
            : [
                {
                  reason: "processing_limit_exceeded",
                  category: "support",
                  path: list
                    ? ["object", 0, ...Array(depth - 2).fill("object")]
                    : Array(depth).fill("object"),
                },
              ],
        );
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
        assert.deepEqual(input, original);
      }
    }
  });

  it("bounds opaque objects, arrays, and JSON literals at their original paths", () => {
    for (const depth of [64, 65]) {
      for (const shape of ["object", "array", "json"]) {
        let value: unknown = null;
        const nesting = depth - (shape === "json" ? 2 : 1);
        for (let index = 0; index < nesting; index += 1) {
          value = shape === "object" ? { child: value } : [value];
        }
        if (shape === "json") value = { "@type": "@json", "@value": value };
        const input = { "@context": CONTEXT, type: "Note", debugData: value };
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, depth === 64);
        const errors = result.diagnostics.filter(
          ({ severity }) => severity === "error",
        );
        assert.deepEqual(
          errors.map(({ reason, path }) => ({ reason, path })),
          depth === 64
            ? []
            : [
                {
                  reason: "processing_limit_exceeded",
                  path: [
                    "debugData",
                    ...(shape === "json" ? ["@value"] : []),
                    ...Array(nesting).fill(shape === "object" ? "child" : 0),
                  ],
                },
              ],
        );
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
        assert.deepEqual(input, original);
      }
    }
  });

  it("stops before reading an over-depth document while checking its siblings", () => {
    let evaluated = false;
    const leaf = Object.defineProperty({ type: "Note" }, "trap", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    let input: Record<string, unknown> = leaf;
    for (let index = 0; index < 65; index += 1) {
      input = { type: "Create", object: input };
    }
    input["@context"] = CONTEXT;
    input.result = false;
    input.to = [];
    const result = validateDocument(input);
    assert.equal(evaluated, false);
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "processing_limit_exceeded", path: Array(65).fill("object") },
        { reason: "invalid_value_shape", path: ["result"] },
      ],
    );
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
    assert.deepEqual(input.to, []);
    assert.ok(Object.getOwnPropertyDescriptor(leaf, "trap")?.get);

    let opaque: unknown = leaf;
    for (let index = 0; index < 64; index += 1) opaque = { child: opaque };
    const extension = validateDocument({
      "@context": CONTEXT,
      type: "Note",
      debugData: opaque,
      to: [],
    });
    assert.equal(evaluated, false);
    assert.equal(extension.complete, false);
    assert.deepEqual(
      extension.diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "processing_limit_exceeded",
          path: ["debugData", ...Array(64).fill("child")],
        },
      ],
    );
    assert.deepEqual(extension.changes, []);
    assert.equal(extension.normalizedDocument, undefined);
  });

  it("keeps sparse and accessor entry findings in nested source order", () => {
    let evaluated = false;
    const object = [{ type: "Like", object: false }, undefined];
    Object.defineProperty(object, "1", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Do not invoke accessors");
      },
    });
    object.length = 3;
    const result = validateDocument({ ...LIKE, type: "Undo", object });
    assert.equal(evaluated, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["object", 0, "object"] },
        { reason: "non_json_value", path: ["object", 1] },
        { reason: "non_json_value", path: ["object", 2] },
      ],
    );
  });

  it("recognizes base and intransitive types in short and full IRI forms without requiring fields", () => {
    for (const type of [
      "Activity",
      "IntransitiveActivity",
      "Arrive",
      "Travel",
      "Question",
    ]) {
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        assert.deepEqual(
          validateDocument({ "@context": CONTEXT, type: spelling }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
      }
    }
  });

  it("does not admit types recognized by Fedify until their checker rules are implemented", () => {
    for (const type of ["Page", "Place", "Image", "Event"]) {
      assert.ok(
        getEntityTypeById(`${CONTEXT}#${type}`),
        `Fedify must recognize ${type}`,
      );
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        const result = validateDocument({
          "@context": CONTEXT,
          type: spelling,
        });
        assert.equal(result.complete, false);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [{ reason: "unsupported_type", path: ["type"] }],
        );
      }
    }
  });

  it("looks up implemented types without invoking the Fedify document parser or network", (test) => {
    const parser = test.mock.method(APObject, "fromJsonLd", () => {
      throw new Error("Type detection must not parse documents");
    });
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    for (const type of [
      "Note",
      "Activity",
      "Like",
      "Create",
      "Undo",
      "Accept",
      "Follow",
      "IntransitiveActivity",
      "Arrive",
    ]) {
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        assert.deepEqual(
          validateDocument({ "@context": CONTEXT, type: spelling }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
      }
    }
    assert.equal(parser.mock.callCount(), 0);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("keeps unknown and foreign type IRIs unsupported instead of guessing from their local names", () => {
    for (const type of [
      "CustomLike",
      `${CONTEXT}#CustomLike`,
      "https://example.com/Like",
    ]) {
      assert.equal(
        getEntityTypeById(type.includes(":") ? type : `${CONTEXT}#${type}`),
        undefined,
      );
      const result = validateDocument({ "@context": CONTEXT, type });
      assert.equal(result.complete, false);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "unsupported_type", path: ["type"] }],
      );
    }
  });

  it("applies shared activity rules to the new ordinary types in compact and full IRI forms", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    for (const type of [
      "Add",
      "Announce",
      "Block",
      "Delete",
      "Dislike",
      "Flag",
      "Ignore",
      "Invite",
      "Join",
      "Leave",
      "Listen",
      "Move",
      "Offer",
      "Read",
      "Reject",
      "Remove",
      "TentativeAccept",
      "TentativeReject",
      "Update",
      "View",
    ]) {
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        // Vocabulary properties remain optional, including actor and object.
        assert.deepEqual(
          validateDocument({ "@context": CONTEXT, type: spelling }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
        const input = {
          "@context": CONTEXT,
          type: spelling,
          actor: false,
          instrument: 123,
          object: [{ type: "Note", content: false }],
          origin: [LIKE.object, false],
          result: 123,
          target: false,
        };
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, true);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [
            { reason: "invalid_value_shape", path: ["actor"] },
            { reason: "invalid_value_shape", path: ["instrument"] },
            { reason: "invalid_value_shape", path: ["object", 0, "content"] },
            { reason: "invalid_value_shape", path: ["origin", 1] },
            { reason: "invalid_value_shape", path: ["result"] },
            { reason: "invalid_value_shape", path: ["target"] },
          ],
        );
        assert.deepEqual(input, original);
      }
    }
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("recognizes inherited activity families in nested new types without applying their social effects", () => {
    const input = {
      ...LIKE,
      type: "TentativeAccept",
      object: [
        {
          type: "Invite",
          object: { type: "Block", actor: false, object: LIKE.actor },
        },
        {
          type: "TentativeReject",
          object: { type: "Update", object: { type: "Note", content: 123 } },
        },
      ],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "invalid_value_shape",
          path: ["object", 0, "object", "actor"],
        },
        {
          reason: "invalid_value_shape",
          path: ["object", 1, "object", "object", "content"],
        },
      ],
    );
    assert.deepEqual(input, original);
  });

  it("uses shared Object rules for Object and Article without activity properties", () => {
    for (const type of ["Object", "Article"]) {
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        assert.deepEqual(
          validateDocument({ "@context": CONTEXT, type: spelling }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
        for (const content of [null, "", "<p>Text</p>"]) {
          assert.deepEqual(
            validateDocument({ "@context": CONTEXT, type: spelling, content }),
            {
              complete: true,
              diagnostics: [],
              changes: [],
            },
          );
        }
        const result = validateDocument({
          "@context": CONTEXT,
          type: spelling,
          actor: LIKE.actor,
          content: false,
          object: LIKE.object,
        });
        assert.equal(result.complete, false);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [
            { reason: "unsupported_property", path: ["actor"] },
            { reason: "invalid_value_shape", path: ["content"] },
            { reason: "unsupported_property", path: ["object"] },
          ],
        );
      }
    }
  });

  it("preserves Object and Article reference values and nested source paths without fetching", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    for (const type of ["Object", "Article"]) {
      const embedded = Object.freeze({
        type: `${CONTEXT}#${type}`,
        id: LIKE.object,
        content: "",
        attributedTo: Object.freeze([LIKE.actor, LIKE.actor]),
        location: Object.freeze([
          LIKE.object,
          Object.freeze({ type: "Object", content: "Place description" }),
        ]),
      });
      const input = Object.freeze({
        ...LIKE,
        type: "Update",
        object: Object.freeze([LIKE.object, embedded, LIKE.object]),
      });
      const original = structuredClone(input);
      assert.deepEqual(validateDocument(input), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
      assert.deepEqual(input, original);
    }
    const result = validateDocument({
      ...LIKE,
      type: "Create",
      object: [
        { type: "Object", attributedTo: [LIKE.actor, false] },
        { type: "Article", location: [{ type: "Object", content: 123 }] },
      ],
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "invalid_value_shape",
          path: ["object", 0, "attributedTo", 1],
        },
        {
          reason: "invalid_value_shape",
          path: ["object", 1, "location", 0, "content"],
        },
      ],
    );
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("checks the five actor types as Objects in root and embedded forms", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    for (const type of [
      "Application",
      "Group",
      "Organization",
      "Person",
      "Service",
    ]) {
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        assert.deepEqual(
          validateDocument({ "@context": CONTEXT, type: spelling }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
        const actor = Object.freeze({
          type: spelling,
          id: LIKE.actor,
          content: "",
        });
        const input = Object.freeze({
          ...LIKE,
          actor: Object.freeze([LIKE.actor, actor, LIKE.actor]),
          object: Object.freeze({
            type: "Article",
            attributedTo: actor,
            location: actor,
          }),
        });
        const original = structuredClone(input);
        assert.deepEqual(validateDocument(input), {
          complete: true,
          diagnostics: [],
          changes: [],
        });
        assert.deepEqual(input, original);
      }
    }
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("reports unsupported actor ranges separately from nested vocabulary errors", () => {
    const result = validateDocument({
      ...LIKE,
      actor: [
        { type: "Note", content: 123 },
        { type: "Person", id: false },
        false,
      ],
      object: {
        type: "Article",
        attributedTo: [
          { type: "Create", object: 123 },
          { type: "Group", content: false },
        ],
      },
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "unsupported_value_form", path: ["actor", 0] },
        { reason: "invalid_value_shape", path: ["actor", 0, "content"] },
        { reason: "invalid_value_shape", path: ["actor", 1, "id"] },
        { reason: "invalid_value_shape", path: ["actor", 2] },
        {
          reason: "unsupported_value_form",
          path: ["object", "attributedTo", 0],
        },
        {
          reason: "invalid_value_shape",
          path: ["object", "attributedTo", 0, "object"],
        },
        {
          reason: "invalid_value_shape",
          path: ["object", "attributedTo", 1, "content"],
        },
      ],
    );
  });

  it("checks embedded Link values while keeping unimplemented actor fields explicit", () => {
    const result = validateDocument({
      ...LIKE,
      actor: [
        { type: "Link", href: 123 },
        {
          type: "Person",
          duration: "PT1H",
        },
      ],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "unsupported_value_form", path: ["actor", 0] },
        { reason: "invalid_value_shape", path: ["actor", 0, "href"] },
        {
          reason: "unsupported_property",
          path: ["actor", 1, "duration"],
        },
      ],
    );
  });

  it("retains nested source aliases and indices for unsupported embedded ranges", () => {
    for (const [type, property] of [
      ["Like", "actor"],
      ["Note", "attributedTo"],
      ...["current", "first", "last", "next", "prev", "partOf"].map(
        (navigation) => ["CollectionPage", navigation],
      ),
    ]) {
      for (const embeddedType of ["Link", "Mention"]) {
        const input = {
          ...LIKE,
          "@context": [
            CONTEXT,
            { relation: { "@id": `${CONTEXT}#${property}`, "@type": "@id" } },
          ],
          object: [
            {
              type,
              relation: [null, { type: embeddedType, href: LIKE.actor }],
            },
          ],
        };
        const original = structuredClone(input);
        const result = validateDocument(input);
        assert.equal(result.complete, false);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [
            {
              reason: "unsupported_value_form",
              path: ["object", 0, "relation", 1],
            },
          ],
        );
        assert.deepEqual(input, original);
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
      }
    }
  });

  it("reports Object-only properties as inapplicable to Link and Mention", () => {
    for (const type of ["Link", "Mention"]) {
      const properties = [
        "attachment",
        "attributedTo",
        "audience",
        "content",
        "contentMap",
        "context",
        "duration",
        "endTime",
        "generator",
        "icon",
        "image",
        "inReplyTo",
        "location",
        "published",
        "replies",
        "startTime",
        "summary",
        "summaryMap",
        "tag",
        "updated",
        "url",
        "to",
        "bto",
        "cc",
        "bcc",
      ];
      const input = {
        "@context": CONTEXT,
        type,
        ...Object.fromEntries(properties.map((property) => [property, true])),
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        properties.sort().map((property) => ({
          reason: "property_not_applicable",
          path: [property],
        })),
      );
      assert.deepEqual(input, original);
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
  });

  it("ignores null Object-only properties on Link and Mention without normalization", () => {
    for (const type of ["Link", "Mention"]) {
      const properties = [
        "attachment",
        "attributedTo",
        "audience",
        "content",
        "contentMap",
        "context",
        "duration",
        "endTime",
        "generator",
        "icon",
        "image",
        "inReplyTo",
        "location",
        "published",
        "replies",
        "startTime",
        "summary",
        "summaryMap",
        "tag",
        "updated",
        "url",
        "to",
        "bto",
        "cc",
        "bcc",
      ];
      const input = {
        "@context": [
          CONTEXT,
          { author: { "@id": "as:attributedTo", "@type": "@id" } },
        ],
        type,
        href: "https://example.com/link",
        author: null,
        ...Object.fromEntries(properties.map((property) => [property, null])),
      };
      const original = structuredClone(input);
      assert.deepEqual(validateDocument(input), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
      assert.deepEqual(input, original);
      const nonNullAlias = validateDocument({
        ...input,
        author: "https://example.com/actor",
      });
      assert.deepEqual(
        nonNullAlias.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "property_not_applicable", path: ["author"] }],
      );
    }
  });

  it("preserves Link language maps and embedded previews supported by Fedify", async () => {
    const input = {
      "@context": CONTEXT,
      type: "Link",
      nameMap: { en: "Hello", ko: "안녕" },
      preview: { type: "Note", content: "Preview" },
    };
    const options = {
      contextLoader: (url: string) =>
        Promise.resolve({
          contextUrl: null,
          documentUrl: url,
          document: structuredClone(preloadedContexts[url]),
        }),
    };
    const parsed = await Link.fromJsonLd(input, options);
    const serialized = await parsed.toJsonLd({ ...options, format: "compact" });
    assert.ok(serialized !== null && typeof serialized === "object");
    assert.ok("nameMap" in serialized && "preview" in serialized);
    assert.deepEqual(serialized.nameMap, input.nameMap);
    assert.deepEqual(serialized.preview, input.preview);
    assert.deepEqual(validateDocument(input), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
  });

  it("detects actor/attribution cycles without rejecting shared actors in separate branches", () => {
    const actor: Record<string, unknown> = { type: "Person", id: LIKE.actor };
    actor.attributedTo = actor;
    const result = validateDocument({ ...LIKE, actor: [actor, actor] });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "non_json_value", path: ["actor", 0, "attributedTo"] },
        { reason: "non_json_value", path: ["actor", 1, "attributedTo"] },
      ],
    );
  });

  it("reports a non-null intransitive object as inapplicable regardless of its shape", () => {
    for (const type of [
      "IntransitiveActivity",
      "Arrive",
      "Travel",
      "Question",
    ]) {
      for (const object of [
        false,
        123,
        LIKE.object,
        { type: "Note", content: false },
      ]) {
        const result = validateDocument({ "@context": CONTEXT, type, object });
        assert.equal(result.complete, true);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [{ reason: "property_not_applicable", path: ["object"] }],
        );
      }
      assert.deepEqual(
        validateDocument({ "@context": CONTEXT, type, object: [null] }),
        {
          complete: true,
          diagnostics: [],
          changes: [],
        },
      );
      const listed = validateDocument({
        "@context": CONTEXT,
        type,
        object: [null, LIKE.object],
      });
      assert.equal(listed.complete, true);
      assert.deepEqual(
        listed.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "property_not_applicable", path: ["object", 1] }],
      );
    }
  });

  it("checks nested intransitive activities while continuing independent fields and siblings", () => {
    const input = {
      ...LIKE,
      type: "Activity",
      object: [
        {
          type: `${CONTEXT}#Arrive`,
          actor: false,
          location: [LIKE.object, 123],
          object: { type: "Note", content: false },
          origin: false,
        },
        {
          type: `${CONTEXT}#IntransitiveActivity`,
          object: null,
          result: { type: "Activity", object: 123 },
        },
        { type: "Activity", object: LIKE.object },
      ],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["object", 0, "actor"] },
        { reason: "invalid_value_shape", path: ["object", 0, "location", 1] },
        { reason: "property_not_applicable", path: ["object", 0, "object"] },
        { reason: "invalid_value_shape", path: ["object", 0, "origin"] },
        {
          reason: "invalid_value_shape",
          path: ["object", 1, "result", "object"],
        },
      ],
    );
    assert.deepEqual(input, original);
  });

  it("shares activity relations with the newly supported types and keeps location optional", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    for (const type of [
      "Activity",
      "IntransitiveActivity",
      "Arrive",
      "Travel",
      "Question",
    ]) {
      const input = Object.freeze({
        "@context": CONTEXT,
        type,
        actor: LIKE.actor,
        target: Object.freeze([
          LIKE.object,
          Object.freeze({ type: "Note", content: "Hello" }),
        ]),
        origin: LIKE.object,
        result: Object.freeze({ type: "Activity", object: LIKE.object }),
        instrument: LIKE.object,
        location: Object.freeze([
          LIKE.object,
          Object.freeze({ type: "Note", content: "Place" }),
          LIKE.object,
        ]),
      });
      const original = structuredClone(input);
      assert.deepEqual(validateDocument(input), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
      assert.deepEqual(input, original);
    }
    for (const type of ["Note", "Like"]) {
      assert.deepEqual(
        validateDocument({ "@context": CONTEXT, type, location: null }),
        { complete: true, diagnostics: [], changes: [] },
      );
    }
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("reports unsupported location types and inherited context overrides without guessing", () => {
    const result = validateDocument({
      ...LIKE,
      type: "Arrive",
      object: null,
      location: [
        { type: "Place", name: "Work" },
        {
          "@context": "https://remote.example/context",
          type: "Note",
          content: 123,
        },
        false,
      ],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "unsupported_type", path: ["location", 0, "type"] },
        {
          reason: "context_unavailable_offline",
          path: ["location", 1, "@context"],
        },
        { reason: "invalid_value_shape", path: ["location", 2] },
      ],
    );
  });

  for (const mode of ["oneOf", "anyOf"]) {
    it(`validates Question ${mode} choices without changing their content or extensions`, async () => {
      const input = {
        "@context": [CONTEXT, { score: "https://example.com/score" }],
        type: "Create",
        object: {
          type: "Question",
          content: "",
          [mode]: [
            { type: "Note", name: "A", content: "Details", score: 3 },
            { type: "Object", name: "B" },
          ],
        },
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [
          {
            reason: "extension_property_unchecked",
            path: ["object", mode, 0, "score"],
          },
        ],
      );
      assert.deepEqual(result.changes, []);
      assert.deepEqual(input, original);
      assert.ok(
        describeDocument(input)?.some(
          (node) =>
            node.path.join(".") === `object.${mode}.0` &&
            node.property === mode,
        ),
      );
      // Exercise the installed public decoder's supported option range.
      const poll = await Question.fromJsonLd({
        "@context": CONTEXT,
        ...input.object,
      });
      const names: string[] = [];
      const options =
        mode === "oneOf"
          ? poll.getExclusiveOptions()
          : poll.getInclusiveOptions();
      for await (const option of options) names.push(String(option.name));
      assert.deepEqual(names, ["A", "B"]);
    });
  }

  it("reports both Question choice modes at their original nested aliases", () => {
    const result = validateDocument({
      "@context": [
        CONTEXT,
        {
          exclusive: { "@id": "as:oneOf", "@type": "@id" },
          extraExclusive: { "@id": "as:oneOf", "@type": "@id" },
          inclusive: { "@id": "as:anyOf", "@type": "@id" },
          absentInclusive: { "@id": "as:anyOf", "@type": "@id" },
        },
      ],
      type: "Update",
      object: {
        type: "Question",
        exclusive: [{ type: "Note", name: "A" }],
        extraExclusive: [{ type: "Note", name: "C" }],
        inclusive: [{ type: "Note", name: "B" }],
        absentInclusive: [null],
      },
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, category, severity, path }) => ({
        reason,
        category,
        severity,
        path,
      })),
      [
        {
          reason: "mutually_exclusive_properties",
          category: "vocabulary",
          severity: "error",
          path: ["object", "exclusive"],
        },
        {
          reason: "mutually_exclusive_properties",
          category: "vocabulary",
          severity: "error",
          path: ["object", "extraExclusive"],
        },
        {
          reason: "mutually_exclusive_properties",
          category: "vocabulary",
          severity: "error",
          path: ["object", "inclusive"],
        },
      ],
    );
    assert.equal(
      describeDocument({
        "@context": CONTEXT,
        type: "Question",
        oneOf: { type: "Note" },
        anyOf: { type: "Note" },
      }),
      null,
    );
  });

  it("validates a Question with many choice aliases and an absent opposing mode", () => {
    const aliases = Array.from({ length: 256 }, (_, index) => `choice${index}`);
    const result = validateDocument({
      "@context": [
        CONTEXT,
        Object.fromEntries(
          aliases.map((alias) => [
            alias,
            { "@id": "as:oneOf", "@type": "@id" },
          ]),
        ),
      ],
      type: "Question",
      ...Object.fromEntries(
        aliases.map((alias) => [alias, [{ type: "Note", name: alias }]]),
      ),
      anyOf: Array.from({ length: 5_000 }, () => null),
    });
    assert.deepEqual(result, { complete: true, diagnostics: [], changes: [] });
  });

  it("checks expanded Question choice references and embedded choice identifiers", () => {
    const input = {
      "@context": [
        CONTEXT,
        {
          host: "https://example.org:",
          choice_id: { "@id": "https://example.org/choices/", "@prefix": true },
          options: { "@id": "as:anyOf", "@type": "@id" },
        },
      ],
      type: "Create",
      object: {
        type: "Question",
        options: ["host:bad", { type: "Note", id: "host:bad" }],
      },
    };
    const result = validateDocument(input);
    assert.deepEqual(
      result.diagnostics.map(({ reason, category, severity, path }) => [
        reason,
        category,
        severity,
        path,
      ]),
      [
        [
          "unsupported_value_form",
          "support",
          "error",
          ["object", "options", 0],
        ],
        [
          "unsupported_value_form",
          "support",
          "error",
          ["object", "options", 1, "id"],
        ],
      ],
    );
    assert.equal(describeDocument(input), null);

    const compact = {
      ...input,
      object: {
        ...input.object,
        options: ["choice_id:A", { type: "Note", id: "choice_id:B" }],
      },
    };
    const described = describeDocument(compact);
    assert.ok(described != null);
    assert.deepEqual(
      described.flatMap(({ identifiers }) => identifiers),
      [
        {
          property: "anyOf",
          path: ["object", "options", 0],
          value: "choice_id:A",
          iri: "https://example.org/choices/A",
        },
        {
          property: "id",
          path: ["object", "options", 1, "id"],
          value: "choice_id:B",
          iri: "https://example.org/choices/B",
        },
      ],
    );
  });

  it("warns about Question choice forms Mastodon may not read without rejecting them", () => {
    for (const [oneOf, expectedReason, expectedPath] of [
      [{ type: "Note", name: "Monday" }, "poll_choices_not_list", ["oneOf"]],
      [
        ["https://example.com/choice", "https://example.com/other"],
        "poll_choice_reference",
        ["oneOf", 0],
      ],
    ] as const) {
      const input = { "@context": CONTEXT, type: "Question", oneOf };
      const result = validateDocument(input);
      assert.equal(result.complete, true);
      assert.deepEqual(result.changes, []);
      assert.deepEqual(
        result.diagnostics.map(({ reason, category, severity, path }) => ({
          reason,
          category,
          severity,
          path,
        })),
        [
          {
            reason: expectedReason,
            category: "compatibility",
            severity: "warning",
            path: expectedPath,
          },
        ],
      );
      assert.ok(describeDocument(input) != null);
    }
  });

  it("keeps Question choice shape failures distinct from unsupported embedded types", () => {
    const result = validateDocument({
      "@context": CONTEXT,
      type: "Question",
      oneOf: [
        false,
        { type: "Note", name: 12 },
        { type: "Link", href: "https://example.com/choice" },
        { name: "Untyped" },
      ],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["oneOf", 0] },
        { reason: "invalid_value_shape", path: ["oneOf", 1, "name"] },
        { reason: "unsupported_value_form", path: ["oneOf", 2] },
        { reason: "unsupported_type", path: ["oneOf", 3, "type"] },
      ],
    );
  });

  it("uses existing Question choice absence, list, and applicability rules", () => {
    for (const value of [null, [null]]) {
      const result = validateDocument({
        "@context": CONTEXT,
        type: "Question",
        oneOf: [{ type: "Note" }],
        anyOf: value,
      });
      assert.deepEqual(result.diagnostics, []);
    }
    const result = validateDocument({
      "@context": CONTEXT,
      type: "Question",
      oneOf: [],
      anyOf: [{ type: "Note" }],
    });
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "empty_property_list", path: ["oneOf"] }],
    );
    assert.equal(Object.hasOwn(result.normalizedDocument!, "oneOf"), false);
    for (const type of ["Note", "Link"]) {
      const invalid = validateDocument({
        "@context": CONTEXT,
        type,
        oneOf: { type: "Note" },
      });
      assert.deepEqual(
        invalid.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "property_not_applicable", path: ["oneOf"] }],
      );
    }
  });

  it("treats null-only Question fields on other types as absent", () => {
    const note = {
      "@context": [
        CONTEXT,
        {
          closing: { "@id": "as:closed", "@type": "xsd:dateTime" },
        },
      ],
      type: "Note",
      oneOf: [null],
      anyOf: [null, null],
      closing: [null],
    };
    assert.deepEqual(validateDocument(note), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
    const malformed = validateDocument({
      ...note,
      oneOf: [null, { type: "Note" }],
      closing: [null, undefined],
    });
    assert.deepEqual(
      malformed.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "non_json_value", path: ["closing", 1] },
        { reason: "property_not_applicable", path: ["oneOf"] },
      ],
    );
  });

  it("accepts Question closed booleans and dates at nested source aliases", () => {
    for (const closed of [
      true,
      false,
      "2026-11-05T12:34:56Z",
      "2026-11-05T12:34:56.123456789+09:00",
      null,
      [null, false],
    ]) {
      const input = {
        "@context": [
          CONTEXT,
          {
            closing: { "@id": "as:closed", "@type": "xsd:dateTime" },
          },
        ],
        type: "Update",
        object: { type: "Question", closing: closed },
      };
      assert.deepEqual(validateDocument(input), {
        complete: true,
        diagnostics: [],
        changes: [],
      });
    }
  });

  it("distinguishes invalid Question closed values from unsupported resource forms", () => {
    for (const [closed, expectedReason, complete] of [
      [42, "invalid_value_shape", true],
      ["not-a-date", "invalid_datetime", true],
      ["2026-02-30T12:00:00Z", "invalid_datetime", true],
      ["2026-11-05T12:34Z", "unsupported_value_form", false],
      [{ type: "Note" }, "unsupported_value_form", false],
      ["https://example.com/condition", "unsupported_value_form", false],
    ] as const) {
      const result = validateDocument({
        "@context": CONTEXT,
        type: "Create",
        object: { type: "Question", closed },
      });
      assert.equal(result.complete, complete);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: expectedReason, path: ["object", "closed"] }],
      );
    }
  });

  it("classifies multiple Question closing values as unsupported", () => {
    const poll = { "@context": CONTEXT, type: "Question" };
    const list = validateDocument({ ...poll, closed: [true, false] });
    assert.equal(list.complete, false);
    assert.deepEqual(
      list.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "unsupported_value_form", path: ["closed"] }],
    );
    const aliases = validateDocument({
      ...poll,
      "@context": [
        CONTEXT,
        {
          closing: { "@id": "as:closed", "@type": "xsd:dateTime" },
        },
      ],
      closed: false,
      closing: "2026-11-05T12:34:56Z",
    });
    assert.equal(aliases.complete, false);
    assert.deepEqual(
      aliases.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "unsupported_value_form", path: ["closed"] },
        { reason: "unsupported_value_form", path: ["closing"] },
      ],
    );
    const empty = validateDocument({ ...poll, closed: [] });
    assert.deepEqual(
      empty.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "empty_property_list", path: ["closed"] }],
    );
    assert.equal(Object.hasOwn(empty.normalizedDocument!, "closed"), false);
    for (const type of ["Note", "Link"]) {
      const result = validateDocument({ ...poll, type, closed: false });
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "property_not_applicable", path: ["closed"] }],
      );
    }
  });

  it("checks standalone and nested Travel and Question through inherited rules", () => {
    const input = {
      ...LIKE,
      type: "Create",
      object: [
        {
          type: `${CONTEXT}#Travel`,
          actor: false,
          object: { type: "Note", content: false },
          origin: [LIKE.object, 123],
          target: LIKE.object,
        },
        {
          type: `${CONTEXT}#Question`,
          object: false,
          result: { type: "Travel", object: 123 },
        },
      ],
    };
    const original = structuredClone(input);
    const result = validateDocument(input);
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["object", 0, "actor"] },
        { reason: "property_not_applicable", path: ["object", 0, "object"] },
        { reason: "invalid_value_shape", path: ["object", 0, "origin", 1] },
        { reason: "property_not_applicable", path: ["object", 1, "object"] },
        {
          reason: "property_not_applicable",
          path: ["object", 1, "result", "object"],
        },
      ],
    );
    assert.deepEqual(input, original);
  });

  it("keeps new intransitive types offline and safely handles nested contexts and accessors", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    let evaluated = false;
    const result = validateDocument({
      ...LIKE,
      type: "Create",
      object: [
        {
          "@context": "https://remote.example/context",
          type: "Question",
          object: 123,
        },
        {
          type: "Travel",
          get target() {
            evaluated = true;
            throw new Error("Do not invoke accessors");
          },
        },
        { type: "Question", content: 123 },
      ],
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "context_unavailable_offline",
          path: ["object", 0, "@context"],
        },
        { reason: "non_json_value", path: ["object", 1, "target"] },
        { reason: "invalid_value_shape", path: ["object", 2, "content"] },
      ],
    );
    assert.equal(evaluated, false);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("checks collection variants and count fields without requiring members or matching visible length", () => {
    for (const type of [
      "Collection",
      "OrderedCollection",
      "CollectionPage",
      "OrderedCollectionPage",
    ]) {
      for (const spelling of [type, `${CONTEXT}#${type}`]) {
        assert.deepEqual(
          validateDocument({ "@context": CONTEXT, type: spelling }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
        assert.deepEqual(
          validateDocument({
            "@context": CONTEXT,
            type: spelling,
            totalItems: 100,
            items: LIKE.object,
          }),
          {
            complete: true,
            diagnostics: [],
            changes: [],
          },
        );
        for (const totalItems of [-1, 1.5, "2", false]) {
          const result = validateDocument({
            "@context": CONTEXT,
            type: spelling,
            totalItems,
          });
          assert.equal(result.complete, true);
          assert.deepEqual(
            result.diagnostics.map(({ reason, path }) => ({ reason, path })),
            [{ reason: "invalid_value_shape", path: ["totalItems"] }],
          );
        }
      }
    }
    assert.deepEqual(
      validateDocument({
        "@context": CONTEXT,
        type: "OrderedCollectionPage",
        startIndex: null,
        totalItems: null,
      }),
      {
        complete: true,
        diagnostics: [],
        changes: [],
      },
    );
  });

  it("preserves nested collection member order and duplicates without fetching references", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected network access");
    });
    const members = Object.freeze([
      LIKE.object,
      Object.freeze({ type: "Article", content: "Text" }),
      LIKE.object,
    ]);
    const target = Object.freeze({
      type: `${CONTEXT}#OrderedCollection`,
      totalItems: 50,
      orderedItems: members,
    });
    const input = Object.freeze({ ...LIKE, type: "Add", target });
    const original = structuredClone(input);
    assert.deepEqual(validateDocument(input), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
    assert.deepEqual(input, original);
    const result = validateDocument({
      ...LIKE,
      type: "Add",
      target: {
        type: "OrderedCollection",
        totalItems: -1,
        orderedItems: [
          LIKE.object,
          { type: "CollectionPage", items: [{ type: "Note", content: 123 }] },
          false,
        ],
      },
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "invalid_value_shape",
          path: ["target", "orderedItems", 1, "items", 0, "content"],
        },
        { reason: "invalid_value_shape", path: ["target", "orderedItems", 2] },
        { reason: "invalid_value_shape", path: ["target", "totalItems"] },
      ],
    );
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("checks embedded navigation ranges and permits single-value arrays", () => {
    const result = validateDocument({
      "@context": CONTEXT,
      type: "OrderedCollectionPage",
      current: { type: "OrderedCollectionPage", startIndex: -1 },
      first: { type: "CollectionPage", items: 123 },
      last: { type: "Collection" },
      next: ["https://example.com/page"],
      partOf: { type: "OrderedCollection", totalItems: false },
      prev: { type: "Link", href: 123 },
      startIndex: -1,
    });
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_value_shape", path: ["current", "startIndex"] },
        { reason: "invalid_value_shape", path: ["first", "items"] },
        { reason: "invalid_value_shape", path: ["last"] },
        { reason: "invalid_value_shape", path: ["partOf", "totalItems"] },
        { reason: "unsupported_value_form", path: ["prev"] },
        { reason: "invalid_value_shape", path: ["prev", "href"] },
        { reason: "invalid_value_shape", path: ["startIndex"] },
      ],
    );
    const unsupported = validateDocument({
      "@context": CONTEXT,
      type: "Note",
      items: LIKE.object,
      totalItems: 1,
    });
    assert.equal(unsupported.complete, false);
    assert.ok(
      unsupported.diagnostics.every(
        ({ reason }) => reason === "unsupported_property",
      ),
    );
  });

  it("handles actor collection links, page cycles, and sparse member entries through shared traversal", () => {
    for (const type of [
      "Application",
      "Group",
      "Organization",
      "Person",
      "Service",
    ]) {
      assert.deepEqual(
        validateDocument({
          "@context": CONTEXT,
          type,
          inbox: { type: "OrderedCollectionPage", startIndex: 0 },
          outbox: "https://example.com/outbox",
          following: { type: "OrderedCollection", totalItems: 0 },
          followers: { type: "CollectionPage" },
          liked: LIKE.object,
        }),
        { complete: true, diagnostics: [], changes: [] },
      );
    }
    const page: Record<string, unknown> = { type: "CollectionPage" };
    page.next = page;
    const result = validateDocument({
      "@context": CONTEXT,
      type: "Collection",
      first: page,
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "non_json_value", path: ["first", "next"] }],
    );
    const items = [LIKE.object];
    items.length = 2;
    const sparse = validateDocument({
      "@context": CONTEXT,
      type: "Collection",
      items,
    });
    assert.deepEqual(
      sparse.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "non_json_value", path: ["items", 1] }],
    );
  });

  for (const property of ["target", "origin", "result", "instrument"]) {
    it(`accepts ${property} references and supported embedded values without fetching or changing them`, (test) => {
      const fetch = test.mock.method(globalThis, "fetch", () => {
        throw new Error("Unexpected network access");
      });
      const note = Object.freeze({ type: "Note", content: "Hello" });
      const activity = Object.freeze({ type: "Follow", object: LIKE.actor });
      for (const type of ["Like", "Create", "Undo", "Accept", "Follow"]) {
        for (const value of [
          null,
          LIKE.object,
          note,
          activity,
          Object.freeze([LIKE.object, note, activity, LIKE.object]),
        ]) {
          const input = Object.freeze({ ...LIKE, type, [property]: value });
          const original = structuredClone(input);
          assert.deepEqual(validateDocument(input), {
            complete: true,
            diagnostics: [],
            changes: [],
          });
          assert.deepEqual(input, original);
        }
      }
      assert.equal(fetch.mock.callCount(), 0);
    });

    it(`checks ${property} list entries and nested properties in source order`, () => {
      const result = validateDocument({
        ...LIKE,
        [property]: [
          123,
          { type: "Note", content: false },
          { type: "Undo", [property]: { type: "Like", object: false } },
          "https://example.com/not valid",
          { type: "Page" },
          false,
        ],
      });
      assert.equal(result.complete, false);
      assert.deepEqual(
        result.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [
          { reason: "invalid_value_shape", path: [property, 0] },
          { reason: "invalid_value_shape", path: [property, 1, "content"] },
          {
            reason: "invalid_value_shape",
            path: [property, 2, property, "object"],
          },
          { reason: "invalid_iri", path: [property, 3] },
          { reason: "unsupported_type", path: [property, 4, "type"] },
          { reason: "invalid_value_shape", path: [property, 5] },
        ],
      );
    });
  }

  it("keeps undecided relation forms unsupported and restricts the new properties to activities", () => {
    for (const property of ["target", "origin", "result", "instrument"]) {
      for (const [value, expectedPath] of [
        [[[LIKE.object]], [property, 0]],
        ["/relative", [property]],
      ] as const) {
        const result = validateDocument({ ...LIKE, [property]: value });
        assert.equal(result.complete, false);
        assert.deepEqual(
          result.diagnostics.map(({ reason, path }) => ({ reason, path })),
          [{ reason: "unsupported_value_form", path: expectedPath }],
        );
      }
      const note = validateDocument({
        "@context": CONTEXT,
        type: "Note",
        [property]: LIKE.object,
      });
      assert.equal(note.complete, false);
      assert.deepEqual(
        note.diagnostics.map(({ reason, path }) => ({ reason, path })),
        [{ reason: "unsupported_property", path: [property] }],
      );
    }
  });

  it("applies nested context blocking and cycle detection to the new relations", () => {
    const input: Record<string, unknown> = {
      ...LIKE,
      instrument: {
        "@context": "https://remote.example/context",
        type: "Note",
        content: 123,
      },
      origin: false,
      result: { type: "Note", content: 123 },
    };
    input.target = input;
    const result = validateDocument(input);
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "context_unavailable_offline",
          path: ["instrument", "@context"],
        },
        { reason: "invalid_value_shape", path: ["origin"] },
        { reason: "invalid_value_shape", path: ["result", "content"] },
        { reason: "non_json_value", path: ["target"] },
      ],
    );
  });

  it("keeps nested lists incomplete", () => {
    const result = validateDocument({ ...LIKE, object: [[LIKE.object]] });
    assert.equal(result.complete, false);
    assert.equal(result.diagnostics[0]?.reason, "unsupported_value_form");
    assert.deepEqual(result.diagnostics[0]?.path, ["object", 0]);
  });

  it("does not evaluate list accessors or silently skip sparse entries", () => {
    let evaluated = false;
    const accessor = [LIKE.object];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Do not invoke input accessors");
      },
    });
    const sparse = [LIKE.object];
    sparse.length = 2;
    for (const [object, index] of [
      [accessor, 0],
      [sparse, 1],
    ] as const) {
      const result = validateDocument({ ...LIKE, object });
      assert.equal(result.diagnostics[0]?.reason, "non_json_value");
      assert.deepEqual(result.diagnostics[0]?.path, ["object", index]);
    }
    assert.equal(evaluated, false);
  });

  it("does not impose the deferred value-count budget on reference lists", () => {
    const result = validateDocument({
      ...LIKE,
      actor: Array(6000).fill(LIKE.actor),
      object: Array(6000).fill(LIKE.object),
    });
    assert.deepEqual(result, { complete: true, diagnostics: [], changes: [] });
  });

  it("reports an implicit context as a warning rather than rejection", () => {
    const result = validateDocument({ type: "Like", object: LIKE.object });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.diagnostics.map(({ reason, severity }) => ({ reason, severity })),
      [{ reason: "implicit_activitystreams_context", severity: "warning" }],
    );
  });

  it("does not evaluate getters in a non-JSON input", () => {
    let evaluated = false;
    const input = {
      ...LIKE,
      get object() {
        evaluated = true;
        throw new Error("Do not invoke input accessors");
      },
    };
    const result = validateDocument(input);
    assert.equal(evaluated, false);
    assert.equal(result.diagnostics[0]?.reason, "non_json_value");
    assert.deepEqual(result.diagnostics[0]?.path, ["object"]);
  });

  it("keeps relative references separate from malformed references", () => {
    const relative = validateDocument({ ...LIKE, object: "/posts/42" });
    assert.equal(relative.complete, false);
    assert.equal(relative.diagnostics[0]?.reason, "unsupported_value_form");
    const malformed = validateDocument({
      ...LIKE,
      object: "https://example.com/not valid",
    });
    assert.equal(malformed.complete, true);
    assert.equal(malformed.diagnostics[0]?.reason, "invalid_iri");
  });

  it("rejects raw C1 control characters in IRI references", () => {
    const result = validateDocument({
      ...LIKE,
      object: [
        "https://example.com/a\u0080b",
        "https://example.com/a\u0085b",
        "https://example.com/a\u009fb",
        "https://example.com/a\u00a0b",
        "https://example.com/a%C2%85b",
      ],
    });
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        { reason: "invalid_iri", path: ["object", 0] },
        { reason: "invalid_iri", path: ["object", 1] },
        { reason: "invalid_iri", path: ["object", 2] },
      ],
    );
  });

  it("retains exactly 100 warnings and marks truncation only for further findings", () => {
    for (const count of [99, 100, 101]) {
      const properties = Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `extra${String(index).padStart(3, "0")}`,
          index,
        ]),
      );
      const input = { ...LIKE, ...properties };
      const result = validateDocument(input);
      assert.equal(result.complete, count <= 100);
      assert.equal(result.diagnostics.length, Math.min(count, 100));
      const findings =
        count > 100 ? result.diagnostics.slice(0, -1) : result.diagnostics;
      assert.ok(
        findings.every(
          ({ reason, severity }) =>
            reason === "extension_property_unchecked" && severity === "warning",
        ),
      );
      assert.deepEqual(
        findings.map(({ path }) => path),
        Object.keys(properties)
          .slice(0, findings.length)
          .map((key) => [key]),
      );
      assert.equal(
        result.diagnostics.at(-1)?.reason,
        count > 100
          ? "diagnostic_limit_reached"
          : "extension_property_unchecked",
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
  });

  it("distinguishes complete vocabulary errors from diagnostic truncation at the boundary", () => {
    for (const count of [99, 100, 101]) {
      const result = validateDocument({
        ...LIKE,
        actor: Array(count).fill(false),
      });
      assert.equal(result.complete, count <= 100);
      assert.equal(result.diagnostics.length, Math.min(count, 100));
      assert.equal(
        result.diagnostics.at(-1)?.reason,
        count > 100 ? "diagnostic_limit_reached" : "invalid_value_shape",
      );
      if (count <= 100) {
        assert.deepEqual(result.diagnostics.at(-1)?.path, ["actor", count - 1]);
      }
      assert.ok(
        result.diagnostics.every(({ severity }) => severity === "error"),
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
  });

  it("allows an omission preview with exactly 100 warnings but withholds a truncated one", () => {
    for (const count of [99, 100, 101]) {
      const input = {
        ...LIKE,
        object: Array.from({ length: count }, () => ({
          type: "Note",
          content: [],
        })),
      };
      const original = structuredClone(input);
      const result = validateDocument(input);
      assert.equal(result.complete, count <= 100);
      assert.equal(result.diagnostics.length, Math.min(count, 100));
      if (count <= 100) {
        assert.equal(result.changes.length, count);
        assert.ok(
          result.diagnostics.every(
            ({ reason }) => reason === "empty_property_list",
          ),
        );
        assert.deepEqual(result.normalizedDocument, {
          ...input,
          object: Array.from({ length: count }, () => ({ type: "Note" })),
        });
      } else {
        assert.equal(
          result.diagnostics.at(-1)?.reason,
          "diagnostic_limit_reached",
        );
        assert.deepEqual(result.changes, []);
        assert.equal(result.normalizedDocument, undefined);
      }
      assert.deepEqual(input, original);
    }
  });
});

describe("prepareDocument() trusted creation inputs", () => {
  it("keeps path-specific proposals independent for shared source objects", () => {
    const FIRST = "https://example.com/objects/first";
    const SECOND = "https://example.com/objects/second";
    const shared = { type: "Note" };
    const input = { ...LIKE, type: "Create", object: [shared, shared] };
    const result = prepareDocument(input, {
      authority: [{ allowed: true, path: [] }],
      serverOwnedFields: [
        { path: ["object", 0, "id"], value: FIRST },
        { path: ["object", 1, "id"], value: SECOND },
      ],
    });
    assert.equal(result.complete, true);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.normalizedDocument, {
      ...input,
      object: [
        { type: "Note", id: FIRST },
        { type: "Note", id: SECOND },
      ],
    });
    assert.deepEqual(
      result.changes.map((change) =>
        "after" in change ? change.after : undefined,
      ),
      [FIRST, SECOND],
    );
    assert.deepEqual(shared, { type: "Note" });
  });

  it("proposes server fields alongside normalization while preserving opaque data and input", (test) => {
    const fetch = test.mock.method(globalThis, "fetch", () => {
      throw new Error("Unexpected fetch");
    });
    const input = {
      "@context": CONTEXT,
      type: "Note",
      content: "Hello",
      to: [],
      debug: { values: [null, 1] },
    };
    const original = structuredClone(input);
    const optionsBefore = structuredClone(CREATION_OPTIONS);
    const result = prepareDocument(input, CREATION_OPTIONS);
    assert.equal(result.complete, true);
    assert.ok(
      result.diagnostics.every(({ severity }) => severity === "warning"),
    );
    assert.deepEqual(result.normalizedDocument, {
      "@context": CONTEXT,
      type: "Note",
      content: "Hello",
      debug: input.debug,
      id: CREATION_OPTIONS.serverOwnedFields[0]!.value,
      attributedTo: LIKE.actor,
      published: "2026-10-27T12:00:00Z",
    });
    assert.deepEqual(
      result.changes.map(({ operation, path }) => ({ operation, path })),
      [
        { operation: "remove", path: ["to"] },
        { operation: "add", path: ["id"] },
        { operation: "add", path: ["attributedTo"] },
        { operation: "add", path: ["published"] },
      ],
    );
    assert.notEqual(result.normalizedDocument!.debug, input.debug);
    assert.deepEqual(input, original);
    assert.deepEqual(CREATION_OPTIONS, optionsBefore);
    assert.equal(fetch.mock.callCount(), 0);
  });

  it("preserves matching singleton representations and explicitly replaces null absence", () => {
    const input = {
      ...LIKE,
      id: CREATION_OPTIONS.serverOwnedFields[0]!.value,
      attributedTo: [null, LIKE.actor],
      published: "2026-10-27T12:00:00Z",
    };
    assert.deepEqual(prepareDocument(input, CREATION_OPTIONS), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
    const absent = prepareDocument(
      { ...LIKE, actor: null },
      {
        ...CREATION_OPTIONS,
        serverOwnedFields: [{ path: ["actor"], value: LIKE.actor }],
      },
    );
    assert.equal(absent.changes[0]?.operation, "replace");
    assert.deepEqual(
      absent.changes[0] && "before" in absent.changes[0]
        ? absent.changes[0].before
        : undefined,
      null,
    );
    assert.equal(absent.normalizedDocument!.actor, LIKE.actor);
  });

  it("identifies original list entries in server-owned field conflicts", () => {
    const input = { ...LIKE, actor: [null, "https://other.example/actor"] };
    const original = structuredClone(input);
    const result = prepareDocument(input, {
      authority: [{ allowed: true, path: [] }],
      serverOwnedFields: [{ path: ["actor"], value: LIKE.actor }],
    });
    assert.deepEqual(
      result.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [{ reason: "server_owned_field_conflict", path: ["actor", 1] }],
    );
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
    assert.deepEqual(input, original);
  });

  it("replaces the requested present alias and falls back to an existing absent alias", () => {
    const declaration = [
      CONTEXT,
      { performer: { "@id": "as:actor", "@type": "@id" } },
    ];
    for (const [fields, requested, replaced] of [
      [{ actor: null, performer: null }, "performer", "performer"],
      [{ performer: null }, "actor", "performer"],
    ] as const) {
      const input = { "@context": declaration, type: "Like", ...fields };
      const original = structuredClone(input);
      const result = prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [{ path: [requested], value: LIKE.actor }],
      });
      assert.deepEqual(result.diagnostics, []);
      assert.deepEqual(
        result.changes.map(({ operation, path }) => ({ operation, path })),
        [{ operation: "replace", path: [replaced] }],
      );
      assert.deepEqual(result.normalizedDocument, {
        ...input,
        [replaced]: LIKE.actor,
      });
      assert.deepEqual(input, original);
    }
  });

  it("prepares server-owned identifiers from null and null-only arrays", () => {
    for (const value of [null, [], [null], [null, null]]) {
      const input = { ...LIKE, id: value };
      const result = prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [
          { path: ["id"], value: "https://example.com/activities/new" },
        ],
      });
      assert.equal(result.complete, true);
      assert.ok(
        result.diagnostics.every(({ severity }) => severity === "warning"),
      );
      assert.deepEqual(
        result.changes.map((change) => ({
          operation: change.operation,
          path: change.path,
          before: "before" in change ? change.before : undefined,
          after: "after" in change ? change.after : undefined,
        })),
        [
          {
            operation: "replace",
            path: ["id"],
            before: value,
            after: "https://example.com/activities/new",
          },
        ],
      );
      assert.deepEqual(result.normalizedDocument, {
        ...input,
        id: "https://example.com/activities/new",
      });
      assert.deepEqual(input.id, value);
      assert.match(result.diagnostics[0]!.message, /replaced.*server-owned/u);
    }
  });

  it("returns exactly one replacement for an empty server-owned id or published field", () => {
    for (const [property, value] of [
      ["id", "https://example.com/owned"],
      ["published", "2024-01-01T12:34:00Z"],
    ] as const) {
      const input = { "@context": CONTEXT, type: "Note", [property]: [] };
      const original = structuredClone(input);
      const result = prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [{ path: [property], value }],
      });
      assert.equal(result.complete, true);
      assert.equal(result.changes.length, 1);
      assert.deepEqual(result.changes[0], {
        operation: "replace",
        reason: "assign_server_owned_field",
        path: [property],
        before: [],
        after: value,
        message: `Use the server-proposed ${property} for this creation operation.`,
      });
      assert.deepEqual(result.normalizedDocument, {
        ...input,
        [property]: value,
      });
      assert.match(result.diagnostics[0]!.message, /replaced.*server-owned/u);
      assert.deepEqual(input, original);
    }
  });

  it("supersedes owned-field omissions while retaining unrelated omissions", () => {
    for (const property of [
      "id",
      "actor",
      "attributedTo",
      "published",
      "updated",
    ]) {
      const value =
        property === "published" || property === "updated"
          ? "2024-01-01T12:34:00Z"
          : "https://example.com/owned";
      const input = {
        "@context": CONTEXT,
        type: "Create",
        [property]: [],
        to: [],
      };
      const original = structuredClone(input);
      const result = prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [{ path: [property], value }],
      });
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.changes.map(({ operation, path }) => ({ operation, path })),
        [
          { operation: "remove", path: ["to"] },
          { operation: "replace", path: [property] },
        ],
      );
      assert.deepEqual(result.normalizedDocument, {
        "@context": CONTEXT,
        type: "Create",
        [property]: value,
      });
      assert.match(
        result.diagnostics.find(({ path }) => path[0] === property)!.message,
        /replaced.*server-owned/u,
      );
      assert.match(
        result.diagnostics.find(({ path }) => path[0] === "to")!.message,
        /omits/u,
      );
      assert.deepEqual(input, original);
    }
  });

  it("supersedes omissions at the actual nested source alias", () => {
    const input = {
      "@context": [
        CONTEXT,
        { performer: { "@id": "as:actor", "@type": "@id" } },
      ],
      type: "Create",
      object: [{ type: "Like", performer: [], to: [] }],
    };
    const original = structuredClone(input);
    const result = prepareDocument(input, {
      authority: [{ allowed: true, path: [] }],
      serverOwnedFields: [{ path: ["object", 0, "actor"], value: LIKE.actor }],
    });
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.changes.map(({ operation, path }) => ({ operation, path })),
      [
        { operation: "remove", path: ["object", 0, "to"] },
        { operation: "replace", path: ["object", 0, "performer"] },
      ],
    );
    assert.deepEqual(result.normalizedDocument, {
      ...input,
      object: [{ type: "Like", performer: LIKE.actor }],
    });
    assert.match(
      result.diagnostics.find(({ path }) => path.at(-1) === "performer")!
        .message,
      /replaced.*server-owned/u,
    );
    assert.deepEqual(input, original);
  });

  it("rejects conflicting identities and timestamps without changing their values", () => {
    for (const field of CREATION_OPTIONS.serverOwnedFields) {
      const key = field.path[0] as string;
      const value =
        key === "published"
          ? "2025-01-01T00:00:00Z"
          : "https://other.example/value";
      const input = { ...LIKE, [key]: value };
      const original = structuredClone(input);
      const result = prepareDocument(input, {
        ...CREATION_OPTIONS,
        serverOwnedFields: [field],
      });
      assert.equal(result.complete, true);
      assert.deepEqual(
        result.diagnostics.map(({ reason, category, severity, path }) => ({
          reason,
          category,
          severity,
          path,
        })),
        [
          {
            reason: "server_owned_field_conflict",
            category: "authority",
            severity: "error",
            path: [key],
          },
        ],
      );
      assert.equal(result.normalizedDocument, undefined);
      assert.deepEqual(result.changes, []);
      assert.deepEqual(input, original);
    }
  });

  it("separates denied authority from malformed input and never trusts document claims", () => {
    const denied: DocumentPreparationOptions = {
      authority: [{ allowed: false, path: ["object", 0, "actor"] }],
      serverOwnedFields: [],
    };
    const input = {
      ...LIKE,
      object: [{ type: "Follow", actor: false }],
      authority: "allowed",
    };
    const result = prepareDocument(input, denied);
    assert.ok(
      result.diagnostics.some(
        ({ reason, category }) =>
          reason === "invalid_value_shape" && category === "vocabulary",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        ({ reason, category, path }) =>
          reason === "unauthorized_local_identity" &&
          category === "authority" &&
          JSON.stringify(path) === '["object",0,"actor"]',
      ),
    );
    assert.equal(result.normalizedDocument, undefined);
    assert.deepEqual(result.changes, []);
    const malformed = prepareDocument({ ...LIKE, id: 123 }, CREATION_OPTIONS);
    assert.deepEqual(
      malformed.diagnostics.map(({ reason }) => reason),
      ["invalid_value_shape"],
    );
    assert.throws(
      () =>
        prepareDocument(LIKE, {
          ...CREATION_OPTIONS,
          authority: [],
        } as unknown as DocumentPreparationOptions),
      TypeError,
    );
  });

  it("reports each denied path with the reason server code gives", () => {
    const options: DocumentPreparationOptions = {
      authority: [
        { allowed: true, path: [] },
        {
          allowed: false,
          path: ["actor"],
          reason: "unauthorized_remote_identity",
        },
        { allowed: false, path: ["object"], reason: "unknown_remote_resource" },
        { allowed: false, path: ["id"] },
      ],
      serverOwnedFields: [],
    };
    const result = prepareDocument(LIKE, options);
    assert.deepEqual(
      result.diagnostics.map(({ reason, category, severity, path }) => [
        reason,
        category,
        severity,
        path,
      ]),
      [
        ["unauthorized_remote_identity", "authority", "error", ["actor"]],
        ["unknown_remote_resource", "authority", "error", ["object"]],
        ["unauthorized_local_identity", "authority", "error", ["id"]],
      ],
    );
    assert.equal(result.normalizedDocument, undefined);
    assert.throws(
      () =>
        prepareDocument(LIKE, {
          authority: [{ allowed: false, path: [], reason: "made_up" }],
          serverOwnedFields: [],
        } as unknown as DocumentPreparationOptions),
      TypeError,
    );
  });

  it("uses original nested aliases for conflicts and generated previews", () => {
    const input = {
      "@context": [
        CONTEXT,
        {
          created: { "@id": "as:published", "@type": "xsd:dateTime" },
          author: { "@id": "as:attributedTo", "@type": "@id" },
        },
      ],
      type: "Create",
      object: [
        null,
        { type: "Note", created: null, author: [null, LIKE.actor] },
      ],
    };
    const options: DocumentPreparationOptions = {
      authority: [
        { allowed: true, path: [] },
        { allowed: true, path: ["object", 1, "author"] },
      ],
      serverOwnedFields: [
        { path: ["object", 1, "published"], value: "2026-10-27T12:00:00Z" },
        { path: ["object", 1, "attributedTo"], value: LIKE.actor },
      ],
    };
    const original = structuredClone(input);
    const result = prepareDocument(input, options);
    assert.deepEqual(
      result.changes.map(({ path }) => path),
      [["object", 1, "created"]],
    );
    assert.deepEqual(result.normalizedDocument, {
      ...input,
      object: [
        null,
        {
          type: "Note",
          created: "2026-10-27T12:00:00Z",
          author: [null, LIKE.actor],
        },
      ],
    });
    assert.deepEqual(input, original);
    const conflict = prepareDocument(input, {
      ...options,
      serverOwnedFields: [
        {
          path: ["object", 1, "attributedTo"],
          value: "https://other.example/actor",
        },
      ],
    });
    assert.deepEqual(
      conflict.diagnostics.map(({ reason, path }) => ({ reason, path })),
      [
        {
          reason: "server_owned_field_conflict",
          path: ["object", 1, "author", 1],
        },
      ],
    );
  });

  it("rejects invalid trusted values, duplicate semantic fields, and non-document targets", () => {
    for (const serverOwnedFields of [
      [{ path: ["id"], value: "relative" }],
      [{ path: ["published"], value: "not-a-date" }],
      [{ path: ["content"], value: "server text" }],
      [{ path: ["object", "id"], value: LIKE.object }],
      [{ path: ["debug", "id"], value: LIKE.object }],
      [
        { path: ["id"], value: LIKE.object },
        { path: ["identity"], value: LIKE.object },
      ],
    ]) {
      const input = {
        ...LIKE,
        "@context": [CONTEXT, { identity: "@id" }],
        debug: { type: "Note" },
      };
      assert.throws(
        () =>
          prepareDocument(input, { ...CREATION_OPTIONS, serverOwnedFields }),
        TypeError,
      );
    }
  });

  it("preflights caller configuration independently of document errors and authority denials", () => {
    for (const content of ["Hello", 123]) {
      for (const allowed of [true, false]) {
        const input = {
          "@context": [CONTEXT, { identity: "@id" }],
          type: "Note",
          content,
        };
        const original = structuredClone(input);
        for (const serverOwnedFields of [
          [{ path: ["missing", "id"], value: LIKE.object }],
          [{ path: ["content"], value: "server text" }],
          [{ path: ["id"], value: "relative" }],
          [{ path: ["published"], value: "not-a-date" }],
          [
            { path: ["id"], value: LIKE.object },
            { path: ["identity"], value: LIKE.object },
          ],
        ]) {
          assert.throws(
            () =>
              prepareDocument(input, {
                authority: [{ allowed, path: [] }],
                serverOwnedFields,
              }),
            TypeError,
          );
        }
        assert.deepEqual(input, original);
      }
    }
  });

  it("rejects nonempty parent paths below scalar roots before document-error returns", () => {
    for (const input of [5, null, false, "text"]) {
      for (const allowed of [true, false]) {
        for (const path of [
          ["missing", "id"],
          [0, "id"],
          ["missing", "nested", "id"],
        ]) {
          assert.throws(
            () =>
              prepareDocument(input, {
                authority: [{ allowed, path: [] }],
                serverOwnedFields: [{ path, value: LIKE.object }],
              }),
            {
              name: "TypeError",
              message: "Server-owned field parent path does not exist.",
            },
          );
        }
      }
      assert.deepEqual(
        prepareDocument(input, {
          authority: [{ allowed: true, path: [] }],
          serverOwnedFields: [{ path: ["id"], value: LIKE.object }],
        }),
        validateDocument(input),
      );
    }
  });

  it("keeps document diagnostics when malformed type or context blocks target resolution", () => {
    for (const input of [
      null,
      123,
      { "@context": CONTEXT, type: 123 },
      { "@context": CONTEXT, type: "Unknown" },
      { "@context": 123, type: "Note" },
      { "@context": "https://unknown.example/context", type: "Note" },
      { "@context": CONTEXT },
    ]) {
      const expected = validateDocument(input);
      const result = prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [{ path: ["id"], value: LIKE.object }],
      });
      assert.deepEqual(result, expected);
      assert.ok(
        result.diagnostics.some(({ severity }) => severity === "error"),
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
    }
  });

  it("distinguishes a blocked nested target from a definitely missing parent", () => {
    const input = { ...LIKE, object: [{ type: "Unknown" }] };
    assert.deepEqual(
      prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [{ path: ["object", 0, "id"], value: LIKE.object }],
      }),
      validateDocument(input),
    );
    for (const path of [
      ["missing", "id"],
      ["object", 1, "id"],
    ]) {
      assert.throws(
        () =>
          prepareDocument(input, {
            authority: [{ allowed: true, path: [] }],
            serverOwnedFields: [{ path, value: LIKE.object }],
          }),
        TypeError,
      );
    }
  });

  it("keeps preparation targets beyond the nesting limit unavailable rather than invalid caller paths", () => {
    for (const depth of [65, 66]) {
      let input: Record<string, unknown> = { type: "Note" };
      for (let index = 0; index < depth; index += 1) {
        input = { type: "Create", object: input };
      }
      input["@context"] = CONTEXT;
      input.to = [];
      const original = structuredClone(input);
      const result = prepareDocument(input, {
        authority: [{ allowed: true, path: [] }],
        serverOwnedFields: [
          { path: [...Array(depth).fill("object"), "id"], value: LIKE.object },
        ],
      });
      assert.equal(result.complete, false);
      assert.deepEqual(
        result.diagnostics
          .filter(({ severity }) => severity === "error")
          .map(({ reason, path }) => ({ reason, path })),
        [
          {
            reason: "processing_limit_exceeded",
            path: Array(65).fill("object"),
          },
        ],
      );
      assert.deepEqual(result.changes, []);
      assert.equal(result.normalizedDocument, undefined);
      assert.deepEqual(input, original);
    }
  });

  it("does not invoke getters while checking blocked preparation targets", () => {
    let evaluated = false;
    const input = { ...LIKE };
    Object.defineProperty(input, "object", {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("Unexpected getter");
      },
    });
    const result = prepareDocument(input, {
      authority: [{ allowed: true, path: [] }],
      serverOwnedFields: [{ path: ["object", "id"], value: LIKE.object }],
    });
    assert.equal(evaluated, false);
    assert.ok(
      result.diagnostics.some(({ reason }) => reason === "non_json_value"),
    );
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
  });

  it("preserves authority paths as diagnostic locations without requiring document targets", () => {
    const input = { "@context": CONTEXT, type: "Note", content: 123 };
    const path = ["externalIdentity", 5, "actor"];
    const result = prepareDocument(input, {
      authority: [{ allowed: false, path }],
      serverOwnedFields: [{ path: ["id"], value: LIKE.object }],
    });
    assert.deepEqual(
      result.diagnostics.map(({ reason, path: location }) => ({
        reason,
        path: location,
      })),
      [
        { reason: "invalid_value_shape", path: ["content"] },
        { reason: "unauthorized_local_identity", path },
      ],
    );
    assert.deepEqual(result.changes, []);
    assert.equal(result.normalizedDocument, undefined);
  });

  it("revalidates generated fields and keeps incomplete documents without a preview", () => {
    const link = prepareDocument(
      { "@context": CONTEXT, type: "Link" },
      {
        ...CREATION_OPTIONS,
        serverOwnedFields: [{ path: ["actor"], value: LIKE.actor }],
      },
    );
    assert.equal(link.complete, false);
    assert.equal(link.diagnostics[0]?.reason, "unsupported_property");
    assert.equal(link.normalizedDocument, undefined);
    for (const input of [
      { ...LIKE, type: "Unknown" },
      { ...LIKE, "@context": "https://unknown.example/context" },
      { ...LIKE, duration: "PT1H" },
    ]) {
      const result = prepareDocument(input, CREATION_OPTIONS);
      assert.equal(result.complete, false);
      assert.equal(result.normalizedDocument, undefined);
      assert.deepEqual(result.changes, []);
    }
  });

  it("caps authority diagnostics and retains the document-only boundary", () => {
    const authority = Array.from({ length: 110 }, () => ({
      allowed: false,
      path: [],
    }));
    const result = prepareDocument(LIKE, {
      authority:
        authority as unknown as DocumentPreparationOptions["authority"],
      serverOwnedFields: [],
    });
    assert.equal(result.complete, false);
    assert.equal(result.diagnostics.length, 100);
    assert.equal(result.diagnostics.at(-1)?.reason, "diagnostic_limit_reached");
    assert.equal(result.normalizedDocument, undefined);
    assert.deepEqual(validateDocument(LIKE), {
      complete: true,
      diagnostics: [],
      changes: [],
    });
  });
});

describe("describeDocument() semantic view", () => {
  it("names standard properties of every embedded document, whatever their spelling", () => {
    const input = {
      "@context": [
        CONTEXT,
        {
          v: { "@id": `${CONTEXT}#`, "@prefix": true },
          by: { "@id": "as:actor", "@type": "@id" },
          payload: { "@id": `${CONTEXT}#object`, "@type": "@id" },
          identifier: "@id",
          recipients: { "@id": "as:to", "@type": "@id" },
        },
      ],
      type: "Undo",
      identifier: "https://example.com/undo",
      by: "https://example.com/alice",
      recipients: ["https://example.com/bob"],
      "v:summary": "Prefixed",
      payload: [
        "https://example.com/likes/1",
        {
          type: "Like",
          actor: "https://example.com/alice",
          object: LIKE.object,
        },
      ],
      custom: { type: "Note", actor: "https://example.com/mallory" },
      "https://ext.example/ns#flag": true,
    };
    const original = structuredClone(input);
    const nodes = describeDocument(input);
    assert.ok(nodes != null);
    assert.deepEqual(
      nodes.map(({ path, property, type, kind }) => ({
        path,
        property,
        type,
        kind,
      })),
      [
        {
          path: [],
          property: undefined,
          type: `${CONTEXT}#Undo`,
          kind: "activity",
        },
        {
          path: ["payload", 1],
          property: "object",
          type: `${CONTEXT}#Like`,
          kind: "activity",
        },
      ],
    );
    assert.deepEqual(Object.fromEntries(nodes[0]!.properties), {
      actor: ["by"],
      id: ["identifier"],
      object: ["payload"],
      summary: ["v:summary"],
      to: ["recipients"],
      type: ["type"],
    });
    assert.deepEqual(Object.fromEntries(nodes[1]!.properties), {
      actor: ["actor"],
      object: ["object"],
      type: ["type"],
    });
    // Neither `@context` nor any key of a standard property is an extension.
    assert.deepEqual(nodes[0]!.extensionProperties, [
      "custom",
      "https://ext.example/ns#flag",
    ]);
    assert.deepEqual(nodes[1]!.extensionProperties, []);
    assert.deepEqual(input, original);
  });

  it("classifies actors, collections, links, and objects", () => {
    const nodes = describeDocument({
      "@context": CONTEXT,
      type: "Add",
      actor: { type: "Person", id: "https://example.com/alice" },
      object: {
        type: "Note",
        content: "Hello",
        preview: { type: "Link", href: "https://example.com/" },
      },
      target: { type: "OrderedCollection", id: "https://example.com/c" },
    });
    assert.ok(nodes != null);
    assert.deepEqual(
      nodes.map(({ path, property, kind }) => ({ path, property, kind })),
      [
        { path: [], property: undefined, kind: "activity" },
        { path: ["actor"], property: "actor", kind: "actor" },
        { path: ["object"], property: "object", kind: "object" },
        { path: ["object", "preview"], property: "preview", kind: "link" },
        { path: ["target"], property: "target", kind: "collection" },
      ],
    );
  });

  it("expands compact IRI values through prefixes, as Fedify reads them", () => {
    const nodes = describeDocument({
      "@context": [
        CONTEXT,
        { local: { "@id": "https://other.example/users/", "@prefix": true } },
      ],
      type: "Create",
      actor: "https://own.example/users/owner",
      to: ["as:Public", "https://example.com/bob"],
      object: {
        "@context": {
          local: { "@id": "https://third.example/users/", "@prefix": true },
        },
        type: "Like",
        actor: "local:victim",
        object: "https://remote.example/object",
      },
    });
    assert.ok(nodes != null);
    assert.deepEqual(nodes[0]!.identifiers, [
      {
        property: "actor",
        path: ["actor"],
        value: "https://own.example/users/owner",
        iri: "https://own.example/users/owner",
      },
      {
        property: "to",
        path: ["to", 0],
        value: "as:Public",
        iri: `${CONTEXT}#Public`,
      },
      {
        property: "to",
        path: ["to", 1],
        value: "https://example.com/bob",
        iri: "https://example.com/bob",
      },
    ]);
    assert.deepEqual(
      nodes[1]!.identifiers.map(({ property, iri }) => ({ property, iri })),
      [
        { property: "actor", iri: "https://third.example/users/victim" },
        { property: "object", iri: "https://remote.example/object" },
      ],
    );
  });

  it("leaves values unexpanded through terms that are not prefixes", () => {
    const nodes = describeDocument({
      "@context": [CONTEXT, { x: { "@id": "https://own.example/users/" } }],
      type: "Like",
      actor: "x:owner",
      object: LIKE.object,
    });
    assert.ok(nodes != null);
    assert.deepEqual(nodes[0]!.identifiers[0], {
      property: "actor",
      path: ["actor"],
      value: "x:owner",
      iri: "x:owner",
    });
  });

  it("describes node objects in extension values with the context they inherit", () => {
    const nodes = describeDocument({
      "@context": [
        CONTEXT,
        {
          ex: "https://ext.example/ns#",
          hidden: { "@id": "as:bcc", "@type": "@id" },
        },
      ],
      type: "Like",
      actor: "https://example.com/alice",
      object: LIKE.object,
      "ex:quoted": {
        type: "Note",
        to: ["https://example.com/bob", { id: "as:Public" }],
        hidden: "https://example.com/blind",
        "ex:literal": { "@type": "@json", "@value": { bcc: "x" } },
        "ex:value": { "@value": "v" },
      },
      "ex:scoped": [
        { "@context": { secret: "as:bcc" }, secret: "x", inner: { bcc: "y" } },
      ],
    });
    assert.ok(nodes != null);
    assert.equal(nodes.length, 1);
    const { extensions } = nodes[0]!;
    assert.deepEqual(
      extensions.map(({ path, property, uninterpreted }) => ({
        path,
        property,
        uninterpreted,
      })),
      [
        { path: ["ex:quoted"], property: undefined, uninterpreted: false },
        { path: ["ex:quoted", "to", 1], property: "to", uninterpreted: false },
        { path: ["ex:scoped", 0], property: undefined, uninterpreted: true },
        {
          path: ["ex:scoped", 0, "inner"],
          property: undefined,
          uninterpreted: true,
        },
      ],
    );
    assert.deepEqual(Object.fromEntries(extensions[0]!.properties), {
      bcc: ["hidden"],
      to: ["to"],
      type: ["type"],
    });
    assert.deepEqual(
      extensions[0]!.identifiers.map(({ property, iri }) => ({
        property,
        iri,
      })),
      [
        { property: "bcc", iri: "https://example.com/blind" },
        { property: "to", iri: "https://example.com/bob" },
      ],
    );
    assert.deepEqual(extensions[1]!.identifiers, [
      {
        property: "id",
        path: ["ex:quoted", "to", 1, "id"],
        value: "as:Public",
        iri: `${CONTEXT}#Public`,
      },
    ]);
    assert.deepEqual(Object.fromEntries(extensions[3]!.properties), {});
  });

  it("reads extension node objects through containers, sets and keyword aliases", () => {
    const nodes = describeDocument({
      "@context": [
        CONTEXT,
        {
          ex: "https://ext.example/ns#",
          listed: { "@id": "as:bcc", "@type": "@id", "@container": "@list" },
        },
      ],
      type: "Like",
      actor: "https://example.com/alice",
      object: LIKE.object,
      "ex:quoted": {
        type: "Delete",
        listed: ["https://example.com/blind"],
        to: {
          "@set": [
            "https://example.com/carol",
            { id: "https://example.com/dave" },
          ],
        },
        "ex:literal": { type: "@json", "@value": { bcc: "x" } },
      },
      "ex:valued": { to: { "@value": "https://example.com/erin" } },
    });
    assert.ok(nodes != null);
    const [quoted, dave, valued] = nodes[0]!.extensions;
    assert.equal(nodes[0]!.extensions.length, 3);
    assert.deepEqual(quoted!.types, [`${CONTEXT}#Delete`]);
    assert.deepEqual(Object.fromEntries(quoted!.properties), {
      bcc: ["listed"],
      to: ["to"],
      type: ["type"],
    });
    assert.deepEqual(
      quoted!.identifiers.map(({ property, path }) => ({ property, path })),
      [
        { property: "bcc", path: ["ex:quoted", "listed", 0] },
        { property: "to", path: ["ex:quoted", "to", "@set", 0] },
      ],
    );
    assert.equal(quoted!.uninterpreted, false);
    assert.deepEqual(dave!.path, ["ex:quoted", "to", "@set", 1]);
    assert.equal(dave!.property, "to");
    assert.deepEqual(dave!.parent, ["ex:quoted"]);
    // A literal is no reference the checker can read.
    assert.deepEqual(valued!.path, ["ex:valued"]);
    assert.equal(valued!.uninterpreted, true);
  });

  const quotedNode = (quoted: unknown) =>
    describeDocument({
      ...LIKE,
      "@context": [
        CONTEXT,
        {
          ex: "https://ext.example/ns#",
          hint: "as:to",
          toMap: { "@id": "as:to", "@container": "@language" },
          labels: { "@id": "ex:labels", "@container": "@language" },
          _: `${CONTEXT}#`,
        },
      ],
      "ex:quoted": quoted,
    })?.[0]?.extensions[0];

  it("leaves extension node objects uninterpreted where references are unread", () => {
    for (const quoted of [
      { type: "Note", hint: "as:Public" },
      { type: "Note", [`${CONTEXT}#to`]: "as:Public" },
      { type: "Note", id: "/notes/1" },
      {
        type: "Note",
        to: { "@context": { as: "https://a.example/" }, "@set": ["as:Public"] },
      },
      { type: "Note", toMap: { id: "as:Public" } },
      { type: "Link", href: ["https://a.example/1", "https://a.example/2"] },
      { type: "Note", id: { id: "https://a.example/1" } },
      // As a reference, a blank node may name a node object defined apart.
      { type: "Note", to: "_:Public" },
      { type: "Note", attributedTo: "_:author" },
      // A value or a list with properties is no valid JSON-LD, nor is a
      // value that is an object but no JSON literal.
      { "@set": [], bcc: "https://a.example/b" },
      { "@value": { bcc: "https://a.example/b" } },
      { type: "Note", "@reverse": { attributedTo: { type: "Note" } } },
      { type: "Note", "@nest": { to: "as:Public" } },
    ]) {
      assert.equal(
        quotedNode(quoted)?.uninterpreted,
        true,
        JSON.stringify(quoted),
      );
    }
    // A node object whose id is used elsewhere is not read apart from it.
    const joined = describeDocument({
      ...LIKE,
      "@context": [CONTEXT, { ex: "https://ext.example/ns#" }],
      "ex:quoted": [
        { type: "Note", attributedTo: { id: "_:author" } },
        { id: "_:author", type: "Link", href: "https://a.example/victim" },
        { id: LIKE.object, type: "Note" },
        { id: "https://a.example/apart", type: "Note" },
        // Its own properties name no other node, but those it holds do.
        {
          id: "https://a.example/self",
          type: "Link",
          href: "https://a.example/self",
        },
        {
          id: "https://a.example/held",
          type: "Note",
          attributedTo: { type: "Link", href: "https://a.example/held" },
        },
      ],
    })?.[0]?.extensions;
    assert.deepEqual(
      joined?.map(({ path, uninterpreted }) => ({ path, uninterpreted })),
      [
        { path: ["ex:quoted", 0], uninterpreted: false },
        { path: ["ex:quoted", 0, "attributedTo"], uninterpreted: true },
        { path: ["ex:quoted", 1], uninterpreted: true },
        { path: ["ex:quoted", 2], uninterpreted: true },
        { path: ["ex:quoted", 3], uninterpreted: false },
        { path: ["ex:quoted", 4], uninterpreted: false },
        { path: ["ex:quoted", 5], uninterpreted: true },
        { path: ["ex:quoted", 5, "attributedTo"], uninterpreted: false },
      ],
    );
    // A value whose keys a context of its own may alias cannot be read, but
    // its value holds no node objects.
    const aliased = describeDocument({
      ...LIKE,
      "@context": [CONTEXT, { ex: "https://ext.example/ns#" }],
      "ex:quoted": {
        "@context": { kind: "@type" },
        kind: "@json",
        "@value": { bcc: "x" },
      },
    })?.[0]?.extensions;
    assert.deepEqual(
      aliased?.map(({ path, uninterpreted }) => ({ path, uninterpreted })),
      [{ path: ["ex:quoted"], uninterpreted: true }],
    );
  });

  it("reads the kinds, blank node ids and language maps of extension node objects", () => {
    const link = quotedNode({
      type: "Link",
      id: "https://example.com/links/1",
      href: "https://example.com/bob",
    });
    assert.equal(link?.uninterpreted, false);
    assert.equal(link?.kind, "link");
    assert.equal(quotedNode({ type: "Note", content: "x" })?.kind, "object");
    // A blank node identifier as an id names no resource, and stays
    // readable, but is no compact IRI, whatever prefix "_" names.
    const blank = quotedNode({ type: "Note", id: "_:b0", to: "as:Public" });
    assert.equal(blank?.uninterpreted, false);
    assert.deepEqual(
      blank?.identifiers.map(({ iri }) => iri),
      ["_:b0", `${CONTEXT}#Public`],
    );
    assert.deepEqual(quotedNode({ type: "_:Delete" })?.types, ["_:Delete"]);
    assert.equal(
      describeDocument({
        ...LIKE,
        "@context": [CONTEXT, { _: `${CONTEXT}#` }],
        type: "_:Like",
      }),
      null,
    );
    // A language map holds strings, whatever its language tags.
    const labelled = quotedNode({ type: "Note", labels: { id: "Halo" } });
    assert.equal(labelled?.uninterpreted, false);
    const labels = describeDocument({
      ...LIKE,
      "@context": [
        CONTEXT,
        {
          labels: {
            "@id": "https://example.com/labels",
            "@container": "@language",
          },
        },
      ],
      labels: { id: "Halo", bcc: "x" },
    });
    assert.deepEqual(labels?.[0]?.extensions, []);
    // A key with a @language container holds node objects in a list.
    const listedLabels = quotedNode({
      type: "Note",
      labels: [{ type: "Note", bcc: "https://a.example/b" }],
    });
    assert.equal(listedLabels?.uninterpreted, false);
    const listedNode = describeDocument({
      ...LIKE,
      "@context": [
        CONTEXT,
        {
          labels: {
            "@id": "https://example.com/labels",
            "@container": "@language",
          },
        },
      ],
      labels: [{ type: "Note", bcc: "https://a.example/b" }],
    })?.[0]?.extensions;
    assert.deepEqual(
      listedNode?.map(({ path, uninterpreted, properties }) => ({
        path,
        uninterpreted,
        bcc: properties.get("bcc"),
      })),
      [{ path: ["labels", 0], uninterpreted: false, bcc: ["bcc"] }],
    );
    // An object in a language map is no valid JSON-LD, and is not read.
    const labelled2 = describeDocument({
      ...LIKE,
      "@context": [
        CONTEXT,
        {
          labels: {
            "@id": "https://example.com/labels",
            "@container": "@language",
          },
        },
      ],
      labels: { en: { bcc: "x" }, ko: ["x", { bcc: "y" }] },
    });
    assert.deepEqual(
      labelled2?.[0]?.extensions.map(({ path, uninterpreted }) => ({
        path,
        uninterpreted,
      })),
      [
        { path: ["labels", "en"], uninterpreted: true },
        { path: ["labels", "ko", 1], uninterpreted: true },
      ],
    );
    // A JSON literal holds data, however its keywords are spelled.
    const literal = describeDocument({
      ...LIKE,
      custom: { type: "@json", "@value": { "@id": 1, bcc: "x" } },
    });
    assert.deepEqual(literal?.[0]?.extensions, []);
  });

  it("returns null unless validation completes without errors", () => {
    assert.equal(describeDocument({ ...LIKE, actor: false }), null);
    assert.equal(describeDocument({ ...LIKE, type: "Place" }), null);
    assert.equal(describeDocument("not a document"), null);
    assert.ok(describeDocument({ ...LIKE, custom: [] }) != null);
  });

  it("returns null for sparse arrays and accessors without evaluating them", () => {
    assert.equal(
      describeDocument({ type: "Note", content: "x", to: new Array(1) }),
      null,
    );
    const to: unknown[] = [];
    let evaluated = false;
    Object.defineProperty(to, 0, {
      enumerable: true,
      get() {
        evaluated = true;
        throw new Error("evaluated");
      },
    });
    assert.equal(describeDocument({ type: "Note", content: "x", to }), null);
    assert.equal(evaluated, false);
  });
});
