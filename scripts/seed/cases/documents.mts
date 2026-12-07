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

import { ensureResource } from "@drfed/models/resource";
import { appendResourceRevision } from "@drfed/models/resource-revision";
import { uuidV7 } from "@drfed/models/uuid";

import { type CaseRun, type SeedCase, labelled } from "../case.mts";
import { ACTIVITY, AS } from "../writers/local.mts";

const UNREGISTERED_IRI = "https://remote.example/unregistered";
const UNKNOWN_IRI = "https://remote.example/unknown";

const nestedUndo: CaseRun = async ({ alice, writer }) => {
  const note = await writer.save({ type: "Note", content: "A liked note" });
  const undo = await writer.save(
    {
      type: "Undo",
      object: { type: "Like", actor: alice.actorIri, object: note.iri },
    },
    ACTIVITY,
  );
  return [labelled("Undo", undo), labelled("Note", note)];
};

const addTarget: CaseRun = async ({ alice, writer }) => {
  const note = await writer.save({ type: "Note", content: "A featured note" });
  const add = await writer.save(
    {
      type: "Add",
      object: note.iri,
      target: { type: "OrderedCollection", id: `${alice.actorIri}/featured` },
    },
    ACTIVITY,
  );
  return [labelled("Add", add)];
};

const unresolvedReferences: CaseRun = async ({ db, writer }) => {
  await ensureResource(db, UNKNOWN_IRI);
  const undo = await writer.save(
    {
      type: "Undo",
      object: [
        { type: "Like", object: UNREGISTERED_IRI },
        { type: "Like", object: UNKNOWN_IRI },
      ],
    },
    ACTIVITY,
  );
  return [labelled("Undo", undo)];
};

const intransitive: CaseRun = async ({ writer }) => [
  labelled("Arrive", await writer.save({ type: "Arrive" }, ACTIVITY)),
];

const editedAfterCreate: CaseRun = async ({ writer }) => {
  const [note, create] = await writer.saveAll(
    { type: "Create", object: { type: "Note", content: "First version" } },
    [
      { path: ["object"], kind: "object", representation: "embedded" },
      ...ACTIVITY,
    ],
  );
  if (note == null || create == null) throw new Error("Missing a resource.");
  await writer.edit(note.id, { content: "Second version" });
  return [labelled("Create", create), labelled("Note", note)];
};

const extensionsAndUninterpreted: CaseRun = async ({ db, alice, writer }) => {
  const extended = await writer.save({
    "@context": [AS, { ex: "https://ext.example/ns#" }],
    type: "Note",
    content: "A note with an extension property",
    "ex:mood": { level: 3 },
  });
  const tagged = await ensureResource(db, `${alice.actorIri}/seed/${uuidV7()}`);
  // The validator refuses `tag`, so the common write cannot save this one.
  await appendResourceRevision(db, {
    resourceId: tagged.id,
    resourceKind: "object",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "local",
    document: {
      "@context": AS,
      id: tagged.iri,
      type: "Note",
      content: "A note that is not interpreted",
      tag: [{ type: "Mention", href: alice.actorIri }],
    },
  });
  return [
    labelled("Note with an extension", extended),
    labelled("Uninterpreted Note", tagged),
  ];
};

const deleted: CaseRun = async ({ writer }) => {
  const note = await writer.save({ type: "Note", content: "Soon deleted" });
  await writer.edit(note.id, { content: "Edited before deletion" });
  await writer.remove(note.id);
  return [labelled("Note", note)];
};

// The ActivityStreams context makes `orderedItems` the list form of
// `as:items`, which keeps its members inside `@list` when the document is
// expanded, and a list may hold a list.  The common write saves no
// collections and refuses lists elsewhere, so the revision is appended
// directly, as for an uninterpreted document, with the attribution that
// places it in workspace A.
const listedItems: CaseRun = async ({ db, alice }) => {
  const reading = await ensureResource(
    db,
    `${alice.actorIri}/seed/${uuidV7()}`,
  );
  await appendResourceRevision(db, {
    resourceId: reading.id,
    resourceKind: "object",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "local",
    document: {
      "@context": AS,
      id: reading.iri,
      type: "Note",
      attributedTo: alice.actorIri,
      content: "A note with listed items",
      orderedItems: [
        { type: "Note", content: "Listed needle one" },
        { "@list": [{ type: "Note", content: "Listed needle two" }] },
      ],
    },
    relations: [
      {
        property: "attributedTo",
        path: null,
        representation: "reference",
        targetIri: alice.actorIri,
      },
    ],
  });
  return [labelled("Note", reading)];
};

/** How documents and histories are read. */
export const DOCUMENT_CASES: readonly SeedCase[] = [
  { key: "nested-undo", title: "Undo(Like(Note)) nesting", run: nestedUndo },
  { key: "add-target", title: "Add with a collection target", run: addTarget },
  {
    key: "unresolved-references",
    title: "References to an unregistered IRI and one of an unknown kind",
    run: unresolvedReferences,
  },
  { key: "intransitive", title: "Arrive without an object", run: intransitive },
  {
    key: "edited-after-create",
    title: "Create(Note), then the Note edited",
    run: editedAfterCreate,
  },
  {
    key: "extensions-and-uninterpreted",
    title: "Extension properties, and a document that is not interpreted",
    run: extensionsAndUninterpreted,
  },
  {
    key: "deleted",
    title: "A deleted object: a whiteout after two snapshots",
    run: deleted,
  },
  {
    key: "listed-items",
    title:
      "A Note whose orderedItems list holds a Note and a nested list; " +
      "searching as:items/as:content for “listed needle” finds it",
    run: listedItems,
  },
];
