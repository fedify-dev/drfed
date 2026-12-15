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
import { Buffer } from "node:buffer";

import type { DocumentLoader } from "@fedify/vocab-runtime";

/**
 * The largest document one plan reads, in bytes of its JSON text: 1 MiB.  A
 * debugging tool has no use for the 16 MiB Fedify reads, and processing a
 * document as JSON-LD costs about three seconds a 12 MiB collection.
 */
const MAXIMUM_DOCUMENT_BYTES = 1_048_576;

/** A document longer than a plan reads. */
export class DocumentTooLargeError extends Error {
  constructor(url: string, bytes: number) {
    super(
      `The document of ${url} has ${bytes} bytes, more than the ` +
        `${MAXIMUM_DOCUMENT_BYTES} bytes a plan reads.`,
    );
    this.name = "DocumentTooLargeError";
  }
}

/**
 * Refuses a document longer than a plan reads before it is parsed as JSON-LD,
 * which is where most of its cost lies.  Fedify has already received it by
 * then, up to its own limit, so this bounds what is processed, not what is
 * transferred.
 * @param load The loader to bound.
 * @returns The loader, refusing a document past the limit.
 */
export const withSizeLimit =
  (load: DocumentLoader): DocumentLoader =>
  async (url, options) => {
    const remote = await load(url, options);
    const bytes = Buffer.byteLength(JSON.stringify(remote.document) ?? "");
    if (bytes > MAXIMUM_DOCUMENT_BYTES) {
      throw new DocumentTooLargeError(remote.documentUrl, bytes);
    }
    return remote;
  };
