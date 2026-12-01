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

/**
 * Build-time compilation of the known property catalog.  This module is not a
 * package entry: it runs inside the `tsdown` build, so that the published
 * package carries the validated data without the YAML sources, the schemas,
 * or the parsers.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type OutputUnit,
  type SchemaObject,
  registerSchema,
  setShouldValidateFormat,
  unregisterSchema,
  validate,
} from "@hyperjump/json-schema/draft-2020-12";
import { BASIC } from "@hyperjump/json-schema/experimental";
// Registers the `format` validators, including `iri`, as a side effect.
// oxlint-disable-next-line import/no-unassigned-import
import "@hyperjump/json-schema/formats";
import type { TsdownPlugin } from "tsdown";
import { type Alias, isAlias, isCollection, isPair, parseDocument } from "yaml";

import type {
  KnownProperties,
  KnownProperty,
  LocalizedText,
} from "../src/known-properties.ts";
import { isLanguageTag, parseLanguageTag } from "../src/language-tag.ts";
import { type LinkIndex, type Links, indexLinks, linkText } from "./links.mts";

const LOCALIZED_FIELDS = ["label", "description"] as const;
const SOURCE_NAMES = {
  catalog: "properties.yaml",
  schema: "properties.schema.yaml",
  links: "links.yaml",
  linksSchema: "links.schema.yaml",
} as const;
const SOURCE_PATHS = {
  catalog: fileURLToPath(new URL("../src/properties.yaml", import.meta.url)),
  schema: fileURLToPath(
    new URL("../src/properties.schema.yaml", import.meta.url),
  ),
  links: fileURLToPath(new URL("../src/links.yaml", import.meta.url)),
  linksSchema: fileURLToPath(
    new URL("../src/links.schema.yaml", import.meta.url),
  ),
} as const;
const PLUGIN_NAME = "drfed:known-properties";

/** The texts of the YAML files that the catalog is compiled from. */
export interface CatalogSources {
  /** The catalog, *src/properties.yaml*. */
  readonly catalog: string;
  /** The catalog's JSON Schema, *src/properties.schema.yaml*. */
  readonly schema: string;
  /** The shared link list, *src/links.yaml*. */
  readonly links: string;
  /** The shared link list's JSON Schema, *src/links.schema.yaml*. */
  readonly linksSchema: string;
}

/** The catalog or its schema failed to parse or to validate. */
export class CatalogError extends Error {
  override name = "CatalogError";
}

/**
 * Collects the mapping keys written as aliases, at any depth.  `uniqueKeys`
 * compares an alias with the node it names as different keys, so an alias key
 * could replace an entry once the document is converted to an object.
 * @param node A node of a parsed YAML document.
 * @returns The alias keys under the node.
 */
const aliasKeysOf = (node: unknown): readonly Alias[] =>
  isCollection(node)
    ? node.items.flatMap((item: unknown) =>
        isPair(item)
          ? [
              ...(isAlias(item.key) ? [item.key] : []),
              ...aliasKeysOf(item.key),
              ...aliasKeysOf(item.value),
            ]
          : aliasKeysOf(item),
      )
    : [];

const parseYaml = (text: string, source: string): unknown => {
  // `yaml` rejects duplicate mapping keys unless `uniqueKeys` is disabled.
  const document = parseDocument(text, { uniqueKeys: true });
  const [error] = document.errors;
  if (error !== undefined) {
    throw new CatalogError(`${source}: ${error.message}`, { cause: error });
  }
  const [alias] = aliasKeysOf(document.contents);
  if (alias !== undefined) {
    throw new CatalogError(
      `${source}: the alias *${alias.source} is used as a mapping key`,
    );
  }
  return document.toJS();
};

const isSchemaObject = (value: unknown): value is SchemaObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decodePointer = (pointer: string): string =>
  pointer
    .replace(/^#/u, "")
    .split("/")
    .slice(1)
    .map((token) =>
      decodeURIComponent(token).replaceAll("~1", "/").replaceAll("~0", "~"),
    )
    .join(" > ");

const keywordOf = (unit: OutputUnit): string =>
  unit.absoluteKeywordLocation.split("/").at(-1) ?? unit.keyword;

/**
 * Flattens validation output into the leaf failures, which name the keyword
 * that rejected the value rather than the applicators above it.
 * @param units The output units of a failed validation.
 * @returns The output units that have no nested errors.
 */
const leafFailures = (units: readonly OutputUnit[]): readonly OutputUnit[] =>
  units.flatMap((unit) =>
    unit.errors?.length ? leafFailures(unit.errors) : [unit],
  );

const describeFailure = (unit: OutputUnit): string => {
  const location = decodePointer(unit.instanceLocation);
  return `${location === "" ? "(root)" : location}: ${keywordOf(unit)}`;
};

const describeLanguage = (language: string): string => {
  const tag = parseLanguageTag(language);
  return tag === null
    ? "not a language tag"
    : `not a minimized language tag; write ${tag}`;
};

/**
 * Describes the languages of localized text that are not written as the
 * language tags `parseLanguageTag()` gives.
 * @param catalog Catalog data that satisfies the schema.
 * @returns A description of each such language, naming where it is.
 */
const languageFailures = (catalog: KnownProperties): readonly string[] =>
  Object.entries(catalog).flatMap(([iri, entry]) =>
    LOCALIZED_FIELDS.flatMap((field) =>
      Object.keys(entry?.[field] ?? {})
        .filter((language) => !isLanguageTag(language))
        .map(
          (language) =>
            `${iri} > ${field} > ${language}: ${describeLanguage(language)}`,
        ),
    ),
  );

const listFailures = (failures: readonly string[]): string =>
  failures.map((failure) => `  - ${failure}`).join("\n");

/**
 * Parses a YAML text and validates it against its JSON Schema, with format
 * assertions enabled.
 * @param text The YAML text.
 * @param schemaText The YAML text of its JSON Schema.
 * @param name The file name of the text, which failures name.
 * @param schemaName The file name of the schema, which failures name.
 * @returns The validated data.
 * @throws {CatalogError} When either text fails to parse or has a key written
 *   as an alias, the text has duplicate keys, or the data does not satisfy
 *   the schema.
 */
const validateYaml = async (
  text: string,
  schemaText: string,
  name: string,
  schemaName: string,
): Promise<unknown> => {
  const data = parseYaml(text, name);
  const schema = parseYaml(schemaText, schemaName);
  if (!isSchemaObject(schema)) {
    throw new CatalogError(`${schemaName}: not a JSON Schema object`);
  }
  // The schema registry is global, so each validation registers its schema
  // under a fresh URI and removes it afterwards.
  const schemaUri = `urn:uuid:${randomUUID()}`;
  registerSchema(schema, schemaUri);
  try {
    setShouldValidateFormat(true);
    const output = await validate(schemaUri, data as SchemaObject, BASIC);
    if (!output.valid) {
      const failures = [
        ...new Set(leafFailures(output.errors ?? []).map(describeFailure)),
      ];
      throw new CatalogError(
        `${name} does not match its schema:\n${listFailures(failures)}`,
      );
    }
  } finally {
    unregisterSchema(schemaUri);
  }
  return data;
};

/**
 * Resolves the link references of every description against the shared link
 * list, appending to each the definitions of the labels it uses.
 * @param catalog Catalog data that satisfies the schema.
 * @param index The shared link list, indexed by `indexLinks()`.
 * @returns The catalog with its descriptions resolved, and a description of
 *   each failure, naming where it is.
 */
const resolveDescriptions = (
  catalog: KnownProperties,
  index: LinkIndex,
): {
  readonly catalog: KnownProperties;
  readonly identifiers: ReadonlySet<string>;
  readonly failures: readonly string[];
} => {
  const resolved = Object.entries(catalog).map(([iri, entry]) => {
    const texts = Object.entries(entry?.description ?? {}).flatMap(
      ([language, text]) =>
        text === undefined ? [] : [{ language, linked: linkText(text, index) }],
    );
    return {
      iri,
      entry: {
        ...entry,
        description: Object.fromEntries(
          texts.map(({ language, linked }) => [language, linked.text]),
        ) as LocalizedText,
      } as KnownProperty,
      identifiers: texts.flatMap(({ linked }) => linked.identifiers),
      failures: texts.flatMap(({ language, linked }) =>
        linked.failures.map(
          (failure) => `${iri} > description > ${language}: ${failure}`,
        ),
      ),
    };
  });
  return {
    catalog: Object.fromEntries(resolved.map(({ iri, entry }) => [iri, entry])),
    identifiers: new Set(resolved.flatMap(({ identifiers }) => identifiers)),
    failures: resolved.flatMap(({ failures }) => failures),
  };
};

/**
 * Validates the catalog and the shared link list against their JSON Schemas,
 * with format assertions enabled, checks that the catalog's languages are
 * written as the language tags `parseLanguageTag()` gives, and resolves the
 * link references of its descriptions against the shared link list.
 * @param sources The texts of the catalog, the shared link list, and their
 *   JSON Schemas.
 * @returns The validated catalog data, each description followed by the
 *   definitions of the labels it uses.
 * @throws {CatalogError} When a text fails to parse or has a key written as
 *   an alias, the catalog or the link list has duplicate keys or does not
 *   satisfy its schema, a language is not written as such a tag, two labels
 *   of the link list are the same label, a description links other than
 *   through a label of the list, or no description uses a label of the list.
 */
export const compileCatalog = async (
  sources: CatalogSources,
): Promise<KnownProperties> => {
  const catalog = (await validateYaml(
    sources.catalog,
    sources.schema,
    SOURCE_NAMES.catalog,
    SOURCE_NAMES.schema,
  )) as KnownProperties;
  const links = (await validateYaml(
    sources.links,
    sources.linksSchema,
    SOURCE_NAMES.links,
    SOURCE_NAMES.linksSchema,
  )) as Links;
  const languages = languageFailures(catalog);
  if (languages.length > 0) {
    throw new CatalogError(
      `properties.yaml has languages that are not minimized language tags:\n${listFailures(languages)}`,
    );
  }
  const { index, failures: duplicates } = indexLinks(links);
  if (duplicates.length > 0) {
    throw new CatalogError(
      `links.yaml has labels that CommonMark matches as one:\n${listFailures(duplicates)}`,
    );
  }
  const resolved = resolveDescriptions(catalog, index);
  const unused = [...index]
    .filter(([identifier]) => !resolved.identifiers.has(identifier))
    .map(([, { label }]) => `${label}: no description uses it`);
  const failures = [...resolved.failures, ...unused];
  if (failures.length > 0) {
    throw new CatalogError(
      `properties.yaml does not link only through the labels of links.yaml:\n${listFailures(failures)}`,
    );
  }
  return resolved.catalog;
};

/**
 * Renders validated catalog data as a JavaScript module whose default export
 * is the data as an object literal.
 * @param catalog The validated catalog data.
 * @returns The module source.
 */
export const renderCatalogModule = (catalog: KnownProperties): string =>
  `export default ${JSON.stringify(catalog, null, 2)};\n`;

/**
 * A `tsdown` plugin that turns *src/properties.yaml* into a JavaScript module
 * after compiling it with `compileCatalog()` together with *src/links.yaml*
 * and their schemas.  It leaves every other module alone, and watch builds
 * rebuild when any of the four files changes.
 * @returns The plugin.
 */
export const knownPropertiesPlugin = (): TsdownPlugin => ({
  name: PLUGIN_NAME,
  async load(id) {
    // The path is native, while an id may use forward slashes on Windows.
    if (resolve(id) !== SOURCE_PATHS.catalog) return null;
    // Rolldown does not watch a module whose source a plugin loads, so every
    // file is registered.
    Object.values(SOURCE_PATHS).forEach((path) => this.addWatchFile(path));
    const read = (path: string): Promise<string> => readFile(path, "utf-8");
    const [catalog, schema, links, linksSchema] = await Promise.all([
      read(SOURCE_PATHS.catalog),
      read(SOURCE_PATHS.schema),
      read(SOURCE_PATHS.links),
      read(SOURCE_PATHS.linksSchema),
    ]);
    try {
      return renderCatalogModule(
        await compileCatalog({ catalog, schema, links, linksSchema }),
      );
    } catch (error) {
      if (error instanceof CatalogError) this.error(error.message);
      throw error;
    }
  },
});
