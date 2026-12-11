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
import { expandDocument } from "@drfed/models/expansion";
import {
  type Activity,
  type RawPropertyValue,
  withRawProperty,
} from "@fedify/vocab";
import { getLogger } from "@logtape/logtape";

import type { JsonObject } from "../local-write/types.ts";

const logger = getLogger(["drfed", "federation", "delivery-plan"]);

const KEYWORD_PREFIX = "@";
const BLANK_NODE_PREFIX = "_:";
const VALUE_KEYWORD = "@value";

/** One property of an expanded node: its IRI and its expanded values. */
export type RawProperty = readonly [
  iri: string,
  values: readonly RawPropertyValue[],
];

const isUndefinedTerm = (key: string): boolean =>
  key.startsWith(BLANK_NODE_PREFIX);

/**
 * Removes the properties no context defines from an expanded value, at any
 * depth.  The ActivityStreams context turns such a term into a blank node
 * identifier, which Fedify refuses as a property; left in, it would make
 * Fedify refuse the whole value around it.  A value object is kept as it is,
 * since what it holds is a literal, not properties.
 * @param value An expanded JSON-LD value.
 * @returns The value without those properties.
 */
export const withoutUndefinedTerms = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutUndefinedTerms);
  if (value === null || typeof value !== "object") return value;
  if (VALUE_KEYWORD in value) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isUndefinedTerm(key))
      .map(([key, entry]) => [key, withoutUndefinedTerms(entry)]),
  );
};

/**
 * Reads the properties of an expanded root node that can be written back:
 * every one named by an IRI.  Keywords, such as `@id` and `@type`, and terms
 * no context defines are left out.
 * @param root The root node of an expanded document.
 * @returns The properties, in the order of the node.
 */
export const rawProperties = (root: unknown): readonly RawProperty[] =>
  root === null || typeof root !== "object" || Array.isArray(root)
    ? []
    : Object.entries(root)
        .filter(
          ([key]) => !key.startsWith(KEYWORD_PREFIX) && !isUndefinedTerm(key),
        )
        .map(
          ([key, values]): RawProperty => [
            key,
            withoutUndefinedTerms(values) as readonly RawPropertyValue[],
          ],
        );

interface Written {
  readonly activity: Activity;
  /** The properties Fedify refused, which stay as they were parsed. */
  readonly refused: readonly string[];
}

/**
 * Writes the properties one at a time, so that one Fedify refuses leaves the
 * others written.
 * @returns The activity with the properties written, and those refused.
 */
const writeProperties = async (
  activity: Activity,
  properties: readonly RawProperty[],
): Promise<Written> =>
  await properties.reduce<Promise<Written>>(
    async (previous, [iri, values]) => {
      const written = await previous;
      try {
        return {
          ...written,
          activity: await withRawProperty(written.activity, iri, values),
        };
      } catch (error) {
        logger.debug("Fedify refused the property {iri}: {error}", {
          iri,
          error,
        });
        return { ...written, refused: [...written.refused, iri] };
      }
    },
    Promise.resolve({ activity, refused: [] }),
  );

/**
 * Makes a parsed activity carry the extension properties of its document.
 *
 * Fedify serializes an activity it sends from the properties it knows, so a
 * property it has no accessor for is left out, on the activity and on every
 * object embedded in it.  Writing the root's expanded properties back makes
 * Fedify publish them: the unknown ones as they are, and the known ones
 * through their decoder, which keeps the unknown properties of the objects
 * they embed.  What arrives means the same, spelled with full IRIs and
 * Fedify's context.
 *
 * Three things are still not sent: a term no context defines, a type Fedify
 * does not know beside one it knows, and a property Fedify refuses, which is
 * logged.  The document is expanded offline; when that fails, the activity is
 * returned as it was parsed.
 * @param activity The activity parsed from the document.
 * @param document The document, with its `@context`.
 * @returns The activity to send.
 */
export async function withExtensionProperties(
  activity: Activity,
  document: JsonObject,
): Promise<Activity> {
  const expansion = await expandDocument(document);
  if (expansion.outcome !== "expanded" || expansion.document.length !== 1) {
    logger.warn(
      "Could not expand the document of {activityId}, so its extension " +
        "properties are not sent.",
      { activityId: activity.id?.href, expansion },
    );
    return activity;
  }
  const written = await writeProperties(
    activity,
    rawProperties(expansion.document[0]),
  );
  if (written.refused.length > 0) {
    logger.warn(
      "Fedify refused {count} properties of {activityId}, which are sent " +
        "as it parsed them: {refused}",
      {
        count: written.refused.length,
        activityId: activity.id?.href,
        refused: written.refused,
      },
    );
  }
  return written.activity;
}
