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

import {
  CAROL_FOLLOWERS_IRI,
  CAROL_IRI,
  type CaseRun,
  type SeedCase,
  carolNote,
  labelled,
} from "../case.mts";
import { ACTIVITY, loadHead, withoutContext } from "../writers/local.mts";
import { receiveNote } from "../writers/received.mts";

const privateEmbedding: CaseRun = async ({ db, alice, writer }) => {
  const iri = carolNote("followers-only");
  const note = await receiveNote(db, {
    iri,
    attributedTo: CAROL_IRI,
    content: "For my followers only",
    to: [CAROL_FOLLOWERS_IRI],
    deliveredTo: [alice],
  });
  // A member of A may read the Note, so may declare it as the source.
  const announce = await writer.save(
    { type: "Announce", object: withoutContext(note.document) },
    ACTIVITY,
    [{ path: ["object"], revisionId: note.revisionId }],
  );
  const head = await loadHead(db, announce.id);
  const undo = await writer.save(
    { type: "Undo", object: withoutContext(head.document) },
    ACTIVITY,
    [
      { path: ["object"], revisionId: head.revisionId },
      { path: ["object", "object"], revisionId: note.revisionId },
    ],
  );
  return [
    labelled("Announce", announce),
    labelled("Undo of the Announce", undo),
    { label: "Carol's Note", id: note.resourceId, iri },
  ];
};

const laterRestricted: CaseRun = async ({ db, alice, bob, writer }) => {
  const iri = carolNote("public-then-private");
  const first = await receiveNote(db, {
    iri,
    attributedTo: CAROL_IRI,
    content: "Public at first",
    to: [PUBLIC_IRI],
    deliveredTo: [alice, bob],
  });
  const liked = await writer.save(
    { type: "Like", object: withoutContext(first.document) },
    ACTIVITY,
    [{ path: ["object"], revisionId: first.revisionId }],
  );
  await receiveNote(db, {
    iri,
    attributedTo: CAROL_IRI,
    content: "Restricted to followers later",
    to: [CAROL_FOLLOWERS_IRI],
    deliveredTo: [alice],
  });
  return [
    labelled("Like", liked),
    { label: "Carol's Note, with its history", id: first.resourceId, iri },
  ];
};

const receivedByBoth: CaseRun = async ({ db, alice, bob }) => {
  const iri = carolNote("followers-only-both");
  const note = await receiveNote(db, {
    iri,
    attributedTo: CAROL_IRI,
    content: "For my followers on both instances",
    to: [CAROL_FOLLOWERS_IRI],
    deliveredTo: [alice, bob],
  });
  return [{ label: "Carol's Note", id: note.resourceId, iri }];
};

/** Who may read a revision. */
export const ACCESS_CASES: readonly SeedCase[] = [
  {
    key: "private-embedding",
    title:
      "Announce embedding a private Note only A received, and the Undo " +
      "embedding that Announce",
    run: privateEmbedding,
  },
  {
    key: "later-restricted",
    title:
      "Like embedding a public revision whose Note A alone later received " +
      "a private revision of, and that Note's history",
    run: laterRestricted,
  },
  {
    key: "received-by-both",
    title: "A private Note both A and B received",
    run: receivedByBoth,
  },
];
