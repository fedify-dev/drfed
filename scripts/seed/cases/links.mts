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

// The pages that link to a resource page read legacy typed rows, so these
// cases create objects with them and record the deliveries of their
// `Create`s; see writers/legacy.mts and writers/deliveries.mts.
//
// Keep dependent database writes sequential.
// oxlint-disable no-await-in-loop

import type { Uuid } from "@drfed/models/uuid";

import type { CaseContext, CaseRun, SeedCase } from "../case.mts";
import {
  ACCEPTED,
  SERVER_ERROR,
  recordDelivery,
  recordRemoteDelivery,
} from "../writers/deliveries.mts";
import { createLegacy } from "../writers/legacy.mts";

/** More edits than the timeline loads at once, which is 20 revisions. */
const LONG_HISTORY_EDITS = 24;
/** More deliveries than an activity's page lists, which is five. */
const MANY_DELIVERIES = 7;

/**
 * Edits a legacy object's content once for each of the given versions.
 */
async function editContents(
  { writer }: CaseContext,
  objectId: Uuid,
  contents: readonly string[],
): Promise<void> {
  for (const content of contents) {
    await writer.edit(objectId, { content: `<p>${content}</p>` });
  }
}

const listedObjects: CaseRun = async (context) => {
  const note = await createLegacy(context, "Note", {
    type: "Note",
    contentHtml: "<p>Listed, first version</p>",
    name: null,
  });
  await editContents(context, note.object.id, [
    "Listed, second version",
    "Listed, third version",
  ]);
  const article = await createLegacy(context, "Article", {
    type: "Article",
    contentHtml: "<p>An article, first version</p>",
    name: "A titled article",
  });
  await editContents(context, article.object.id, [
    "An article, second version",
  ]);
  return [note.object, article.object];
};

const longHistory: CaseRun = async (context) => {
  const note = await createLegacy(context, "Note", {
    type: "Note",
    contentHtml: "<p>Version 1</p>",
    name: null,
  });
  await editContents(
    context,
    note.object.id,
    Array.from(
      { length: LONG_HISTORY_EDITS },
      (_, index) => `Version ${index + 2}`,
    ),
  );
  return [note.object];
};

const deliveredCreate: CaseRun = async (context) => {
  const note = await createLegacy(context, "Note", {
    type: "Note",
    contentHtml: "<p>Delivered to B</p>",
    name: null,
  });
  await recordDelivery(context, note, context.bob, {
    status: "sent",
    statusCode: ACCEPTED,
  });
  await editContents(context, note.object.id, ["Edited after delivery"]);
  return [note.create, note.object];
};

const deletedAfterFailure: CaseRun = async (context) => {
  const note = await createLegacy(context, "Note", {
    type: "Note",
    contentHtml: "<p>Undelivered, then deleted</p>",
    name: null,
  });
  await recordDelivery(context, note, context.bob, {
    status: "failed",
    statusCode: SERVER_ERROR,
    error: "The remote inbox answered 500 Internal Server Error.",
  });
  await context.writer.remove(note.object.id);
  return [note.create, note.object];
};

const manyDeliveries: CaseRun = async (context) => {
  const note = await createLegacy(context, "Note", {
    type: "Note",
    contentHtml: "<p>Sent to many inboxes</p>",
    name: null,
  });
  for (let index = 1; index <= MANY_DELIVERIES; index += 1) {
    await recordRemoteDelivery(
      context,
      note,
      `https://remote${index}.example/inbox`,
      index % 3 === 0
        ? {
            status: "failed",
            statusCode: SERVER_ERROR,
            error: "The remote inbox answered 500 Internal Server Error.",
          }
        : { status: "sent", statusCode: ACCEPTED },
      // The newest delivery is tied to the `Create` by its IRI only.
      index === MANY_DELIVERIES ? null : note.create.id,
    );
  }
  return [note.create, note.object];
};

/** The pages that link to resource pages. */
export const LINK_CASES: readonly SeedCase[] = [
  {
    key: "listed-objects",
    title:
      "Objects on A's actor page with Revision history links: " +
      "a Note edited twice and an Article edited once",
    run: listedObjects,
  },
  {
    key: "long-history",
    title:
      `A Note on A's actor page edited ${LONG_HISTORY_EDITS} times, ` +
      "more than the timeline loads at once",
    run: longHistory,
  },
  {
    key: "delivered-create",
    title:
      "A Create sent by A and received by B: Activity and Object history " +
      "links in both activity logs, the Note edited after delivery",
    run: deliveredCreate,
  },
  {
    key: "deleted-after-failure",
    title:
      "A Create whose delivery from A failed, then its Note deleted: " +
      "gone from A's actor page, but linked from A's activity log",
    run: deletedAfterFailure,
  },
  {
    key: "many-deliveries",
    title:
      `A Create sent by A to ${MANY_DELIVERIES} remote inboxes, the newest ` +
      "recorded by IRI only: its page counts all of them and lists the " +
      "latest five, and the Note's page lists none",
    run: manyDeliveries,
  },
];
