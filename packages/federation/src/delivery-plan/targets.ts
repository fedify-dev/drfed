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

import { PUBLIC_IRI } from "@drfed/models/resource";
import type { AddressingProperty } from "@drfed/models/schema";

import type { Audience, Target } from "./types.ts";

const PUBLIC_IRIS: ReadonlySet<string> = new Set([
  PUBLIC_IRI,
  "as:Public",
  "Public",
]);
/** The addressing properties a delivered document keeps. */
const VISIBLE_PROPERTIES: ReadonlySet<AddressingProperty> = new Set([
  "to",
  "cc",
  "audience",
]);

/** @returns Whether the IRI names someone to deliver to besides the sender. */
export const isRecipientIri = (iri: string, senderIri: string): boolean =>
  iri !== senderIri && !PUBLIC_IRIS.has(iri);

const targets = (iris: readonly string[], senderIri: string): Target[] =>
  [...new Set(iris)]
    .filter((iri) => isRecipientIri(iri, senderIri))
    .map((iri) => ({ iri }));

/**
 * The targets of a revision's addressing, blind recipients included.
 * @returns Each IRI once, without Public and the sender.
 */
export const documentTargets = (
  addressing: readonly { readonly iri: string }[],
  senderIri: string,
): Target[] =>
  targets(
    addressing.map(({ iri }) => iri),
    senderIri,
  );

/**
 * What a revision's document shows a receiving server once `bto` and `bcc`
 * are removed.  An override never changes it, since the document is sent as
 * it is.
 * @param addressing The revision's addressing, blind recipients included.
 * @param followersIri The sender's followers collection, if it has one.
 * @returns The IRIs named in `to`, `cc`, and `audience`, and the followers
 *          collection.
 */
export const documentAudience = (
  addressing: readonly {
    readonly iri: string;
    readonly property: AddressingProperty;
  }[],
  followersIri: string | null,
): Audience => ({
  visibleIris: new Set(
    addressing
      .filter(({ property }) => VISIBLE_PROPERTIES.has(property))
      .map(({ iri }) => iri),
  ),
  followersIri,
});

/**
 * The targets of a destination override.
 * @param followersIri The sender's followers collection, when included.
 * @returns Each IRI once, without Public and the sender.
 */
export const overrideTargets = (
  iris: readonly string[],
  followersIri: string | null,
  senderIri: string,
): Target[] =>
  targets(followersIri == null ? iris : [...iris, followersIri], senderIri);
