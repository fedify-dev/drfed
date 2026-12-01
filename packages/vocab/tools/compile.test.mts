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
import { readFile } from "node:fs/promises";
import { sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { KnownProperties } from "../src/known-properties.ts";
import {
  CatalogError,
  compileCatalog,
  knownPropertiesPlugin,
  renderCatalogModule,
} from "./compile.mts";

const AS = "https://www.w3.org/ns/activitystreams#";
const GTS = "https://gotosocial.org/ns#";
const LOOPS = "https://joinloops.org/ns#";
const SOURCE = "https://www.w3.org/TR/activitystreams-vocabulary/#dfn-actor";

const siblingPath = (name: string): string =>
  fileURLToPath(new URL(`../src/${name}`, import.meta.url));

const readSibling = (name: string): Promise<string> =>
  readFile(siblingPath(name), "utf-8");

const schemaText = await readSibling("properties.schema.yaml");
const linksSchemaText = await readSibling("links.schema.yaml");

const compile = (catalog: string, links = "{}\n"): Promise<KnownProperties> =>
  compileCatalog({
    catalog,
    schema: schemaText,
    links,
    linksSchema: linksSchemaText,
  });

const entry = (key: string, body: string): string =>
  `${JSON.stringify(key)}:\n${body
    .trim()
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n")}\n`;

const ACTOR_BODY = `
label:
  en: Actor
description:
  en: Identifies one or more entities that performed the activity.
range:
  - "${AS}Object"
  - "${AS}Link"
multiple: true
source: "${SOURCE}"
`;

const rejects = (catalogText: string, pattern: RegExp): Promise<void> =>
  assert.rejects(compile(catalogText), {
    name: CatalogError.name,
    message: pattern,
  });

describe("compileCatalog()", () => {
  it("accepts the repository's catalog", async () => {
    const catalog = await compile(
      await readSibling("properties.yaml"),
      await readSibling("links.yaml"),
    );
    assert.ok(catalog[`${AS}actor`]);
  });

  it("accepts a minimal entry and keeps its fields", async () => {
    const catalog = await compile(entry(`${AS}actor`, ACTOR_BODY));
    assert.deepEqual(catalog[`${AS}actor`]?.range, [
      `${AS}Object`,
      `${AS}Link`,
    ]);
    assert.equal(catalog[`${AS}actor`]?.multiple, true);
  });

  it("keeps entries that share a label but differ in IRI", async () => {
    const body = `
label:
  en: Interaction policy
description:
  en: The interaction policy.
source: "https://example.com/docs"
`;
    const catalog = await compile(
      entry(`${GTS}interactionPolicy`, body) +
        entry(`${LOOPS}interactionPolicy`, body),
    );
    assert.deepEqual(Object.keys(catalog), [
      `${GTS}interactionPolicy`,
      `${LOOPS}interactionPolicy`,
    ]);
  });

  it("rejects duplicate IRI keys", () =>
    rejects(
      entry(`${AS}actor`, ACTOR_BODY) + entry(`${AS}actor`, ACTOR_BODY),
      /unique/iu,
    ));

  it("rejects a key written as an alias of an earlier key", () =>
    rejects(
      `? &actor "${AS}actor"\n: ${JSON.stringify({ label: { en: "A" } })}\n` +
        `? *actor\n: ${JSON.stringify({ label: { en: "B" } })}\n`,
      /alias \*actor is used as a mapping key/u,
    ));

  it("rejects a key written as an alias inside an entry", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace(
          "  en: Actor",
          "  &english en: Actor\n  *english : B",
        ),
      ),
      /alias \*english is used as a mapping key/u,
    ));

  it("rejects a key that is not an absolute IRI", () =>
    rejects(entry("actor", ACTOR_BODY), /format/u));

  it("rejects a label without English text", () =>
    rejects(
      entry(`${AS}actor`, ACTOR_BODY.replace("  en: Actor", "  ko: 행위자")),
      /label: required/u,
    ));

  it("rejects a description without English text", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace("  en: Identifies", "  ko: Identifies"),
      ),
      /description: required/u,
    ));

  it("rejects empty English text", () =>
    rejects(
      entry(`${AS}actor`, ACTOR_BODY.replace("  en: Actor", '  en: ""')),
      /label > en: minLength/u,
    ));

  it("rejects English text of whitespace alone", async () => {
    await rejects(
      entry(`${AS}actor`, ACTOR_BODY.replace("  en: Actor", '  en: "   "')),
      /label > en: pattern/u,
    );
    await rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace(
          "  en: Identifies one or more entities that performed the activity.",
          '  en: "\\t"',
        ),
      ),
      /description > en: pattern/u,
    );
  });

  it("keeps text with whitespace between its words", async () => {
    const catalog = await compile(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace("  en: Actor", '  en: "Actor  name"'),
      ),
    );
    assert.equal(catalog[`${AS}actor`]?.label.en, "Actor  name");
  });

  it("rejects a language that is not a language tag", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace("  en: Actor", "  en: Actor\n  fr_CA: Acteur"),
      ),
      /actor > label > fr_CA: not a language tag$/mu,
    ));

  it("rejects a grandfathered language tag", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace("  en: Actor", "  en: Actor\n  i-klingon: Actor"),
      ),
      /actor > label > i-klingon: not a language tag$/mu,
    ));

  it("rejects a language that is not minimized, naming its minimized tag", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace(
          "  en: Identifies",
          "  ko-KR: 행위자\n  en: Identifies",
        ).replace("  en: Actor", "  en: Actor\n  zh-Hant-TW: 行為者"),
      ),
      new RegExp(
        [
          "actor > label > zh-Hant-TW: not a minimized language tag; write zh-TW$",
          "actor > description > ko-KR: not a minimized language tag; write ko$",
        ].join("\n.*"),
        "mu",
      ),
    ));

  it("rejects a language written in another case", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace("  en: Actor", "  en: Actor\n  fr-ca: Acteur"),
      ),
      /actor > label > fr-ca: not a minimized language tag; write fr-CA$/mu,
    ));

  it("accepts minimized language tags", async () => {
    const tags = ["fr-CA", "zh-TW", "de-CH-1996", "pt-PT", "es-419", "ko"];
    const labels = tags.map((tag) => `  ${tag}: Actor`).join("\n");
    const catalog = await compile(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace("  en: Actor", `  en: Actor\n${labels}`),
      ),
    );
    assert.deepEqual(Object.keys(catalog[`${AS}actor`]?.label ?? {}), [
      "en",
      ...tags,
    ]);
  });

  it("rejects an entry without a source", () =>
    rejects(
      entry(`${AS}actor`, ACTOR_BODY.replace(`source: "${SOURCE}"`, "")),
      /actor: required/u,
    ));

  it("rejects a blank node identifier as a key", () =>
    rejects(entry("_:actor", ACTOR_BODY), /_:actor: format/u));

  it("rejects a range with a relative IRI", () =>
    rejects(
      entry(`${AS}actor`, ACTOR_BODY.replace(`"${AS}Link"`, "Link")),
      /range > 1: format/u,
    ));

  it("rejects a range with a blank node identifier", () =>
    rejects(
      entry(`${AS}actor`, ACTOR_BODY.replace(`"${AS}Link"`, '"_:Link"')),
      /range > 1: format/u,
    ));

  it("rejects an empty range", () =>
    rejects(
      entry(
        `${AS}actor`,
        ACTOR_BODY.replace(`  - "${AS}Object"\n  - "${AS}Link"`, "").replace(
          "range:",
          "range: []",
        ),
      ),
      /range: minItems/u,
    ));

  it("rejects an unknown field", () =>
    rejects(
      entry(`${AS}actor`, `${ACTOR_BODY}\nfunctional: true`),
      /additionalProperties/u,
    ));

  it("rejects an empty catalog", () => rejects("{}\n", /minProperties/u));

  it("rejects YAML that does not parse", () =>
    rejects(`"${AS}actor": [\n`, /properties\.yaml/u));
});

const ACTOR_DESCRIPTION =
  "  en: Identifies one or more entities that performed the activity.";

const LINKS = `
BCP47: "https://www.rfc-editor.org/info/bcp47"
ActivityPub inbox: "https://www.w3.org/TR/activitypub/#inbox"
`;

const described = (...texts: readonly string[]): string =>
  texts
    .map((text, index) =>
      entry(
        `${AS}actor${index}`,
        ACTOR_BODY.replace(ACTOR_DESCRIPTION, `  en: ${JSON.stringify(text)}`),
      ),
    )
    .join("");

const descriptionOf = (catalog: KnownProperties, index = 0): string =>
  catalog[`${AS}actor${index}`]?.description.en ?? "";

const rejectsLinks = (
  catalogText: string,
  links: string,
  pattern: RegExp,
): Promise<void> =>
  assert.rejects(compile(catalogText, links), {
    name: CatalogError.name,
    message: pattern,
  });

describe("compileCatalog() with links.yaml", () => {
  it("appends the definitions of the labels a description uses", async () => {
    const catalog = await compile(
      described(
        "A [BCP47] tag; see [5.2 Inbox][ActivityPub inbox] and [bcp47][].",
      ),
      LINKS,
    );
    assert.equal(
      descriptionOf(catalog),
      "A [BCP47] tag; see [5.2 Inbox][ActivityPub inbox] and [bcp47][].\n\n" +
        "[BCP47]: <https://www.rfc-editor.org/info/bcp47>\n" +
        "[ActivityPub inbox]: <https://www.w3.org/TR/activitypub/#inbox>",
    );
  });

  it("matches labels as CommonMark does", async () => {
    const catalog = await compile(
      described("See [the inbox][activitypub  INBOX].", "A [BCP47] tag."),
      LINKS,
    );
    assert.match(descriptionOf(catalog), /^\[ActivityPub inbox\]: </mu);
    assert.doesNotMatch(descriptionOf(catalog), /BCP47/u);
  });

  it("leaves a description without references as it is", async () => {
    const catalog = await compile(
      described(
        "Written as `[sic]` or \\[sic\\].",
        "[BCP47] and [ActivityPub inbox]",
      ),
      LINKS,
    );
    assert.equal(descriptionOf(catalog), "Written as `[sic]` or \\[sic\\].");
  });

  it("rejects a label that links.yaml does not list", () =>
    rejectsLinks(
      described("Defined by [RFC9999].", "[BCP47] and [ActivityPub inbox]"),
      LINKS,
      /actor0 > description > en: has a label links\.yaml does not list, or a bracket to escape: Defined by \[RFC9999\]\.$/mu,
    ));

  it("rejects a full reference to a label that links.yaml does not list", () =>
    rejectsLinks(
      described("See [the spec][RFC9999].", "[BCP47] and [ActivityPub inbox]"),
      LINKS,
      /actor0 > description > en: has a label links\.yaml does not list/u,
    ));

  it("rejects an inline link and an autolink", () =>
    rejectsLinks(
      described(
        "See [the spec](https://example.com/spec) or <https://example.com/>.",
        "[BCP47] and [ActivityPub inbox]",
      ),
      LINKS,
      new RegExp(
        [
          "actor0 > description > en: links to https://example\\.com/spec instead",
          "actor0 > description > en: links to https://example\\.com/ instead",
        ].join(".*\n.*"),
        "mu",
      ),
    ));

  it("rejects a definition in a description", () =>
    rejectsLinks(
      described(
        "See [spec].\n\n[spec]: https://example.com/spec",
        "[BCP47] and [ActivityPub inbox]",
      ),
      LINKS,
      /actor0 > description > en: defines the label \[spec\] itself/u,
    ));

  it("rejects a label that no description uses", () =>
    rejectsLinks(
      described("A [BCP47] tag."),
      LINKS,
      /^ {2}- ActivityPub inbox: no description uses it$/mu,
    ));

  it("rejects labels that CommonMark matches as one", () =>
    rejectsLinks(
      described("A [BCP47] tag."),
      `${LINKS}bcp47: "https://www.rfc-editor.org/info/bcp47"\n`,
      /bcp47: the same label as BCP47/u,
    ));

  it("rejects a link that is not a URI", () =>
    rejectsLinks(
      described("A [BCP47] tag."),
      'BCP47: "bcp47"\n',
      /links\.yaml does not match its schema:\n.*BCP47: format/u,
    ));

  it("rejects a label with a bracket", () =>
    rejectsLinks(
      described("A [BCP47] tag."),
      '"BCP[47]": "https://www.rfc-editor.org/info/bcp47"\n',
      /links\.yaml does not match its schema/u,
    ));
});

describe("renderCatalogModule()", () => {
  it("exports the data as an object literal", async () => {
    const catalog = await compile(entry(`${AS}actor`, ACTOR_BODY));
    const source = renderCatalogModule(catalog);
    assert.match(source, /^export default \{/u);
    assert.doesNotMatch(source, /\bimport\b/u);
  });
});

interface LoadCall {
  readonly result: unknown;
  readonly watchFiles: readonly string[];
}

const load = async (id: string): Promise<LoadCall> => {
  const hook = knownPropertiesPlugin().load;
  assert.ok(hook);
  const handler = typeof hook === "function" ? hook : hook.handler;
  const watchFiles: string[] = [];
  const context = {
    addWatchFile: (file: string) => {
      watchFiles.push(file);
    },
    error: (message: string) => {
      throw new Error(message);
    },
  } as unknown as ThisParameterType<typeof handler>;
  const result = await handler.call(context, id);
  return { result, watchFiles };
};

describe("knownPropertiesPlugin()", () => {
  it("leaves other modules alone", async () => {
    const { result, watchFiles } = await load(fileURLToPath(import.meta.url));
    assert.equal(result, null);
    assert.deepEqual(watchFiles, []);
  });

  it("loads the catalog as a module and watches it with its sources", async () => {
    const { result, watchFiles } = await load(siblingPath("properties.yaml"));
    assert.equal(typeof result, "string");
    assert.match(String(result), /^export default \{/u);
    assert.deepEqual(watchFiles, [
      siblingPath("properties.yaml"),
      siblingPath("properties.schema.yaml"),
      siblingPath("links.yaml"),
      siblingPath("links.schema.yaml"),
    ]);
  });

  it("recognizes the catalog by an id with forward slashes", async () => {
    const id = siblingPath("properties.yaml").split(sep).join("/");
    const { result } = await load(id);
    assert.equal(typeof result, "string");
  });
});
