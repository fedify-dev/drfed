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

import { getDocumentLoader } from "@fedify/fedify";
import { type Actor, type Link, isActor, lookupObject } from "@fedify/vocab";

interface FediverseProfile {
  url: string | undefined;
  avatar: string | undefined;
}

const profiles = new Map<string, Promise<FediverseProfile | undefined>>();
const loadDocument = getDocumentLoader();

function httpUrl(entries: (URL | Link | null)[]): string | undefined {
  for (const entry of entries) {
    const url = entry instanceof URL ? entry : entry?.href;
    if (url && (url.protocol === "https:" || url.protocol === "http:")) {
      return url.href;
    }
  }
  return undefined;
}

async function actorAvatar(
  actor: Actor,
  loadWithDeadline: typeof loadDocument,
): Promise<string | undefined> {
  try {
    for await (const icon of actor.getIcons({
      documentLoader: loadWithDeadline,
      contextLoader: loadWithDeadline,
      suppressError: true,
    })) {
      const avatar = httpUrl([...icon.urls, icon.id]);
      if (avatar) return avatar;
    }
  } catch {
    // Keep the actor's profile link when icon lookup fails.
  }
  // A bare icon IRI can point directly to an image rather than JSON-LD.
  return httpUrl(actor.iconIds);
}

async function resolveProfile(
  account: string,
): Promise<FediverseProfile | undefined> {
  if (!/^acct:[^@\s]+@[^@\s]+$/iu.test(account)) return undefined;
  const signal = AbortSignal.timeout(5_000);
  const loadWithDeadline: typeof loadDocument = (url, options) =>
    loadDocument(url, { ...options, signal });
  const actor = await lookupObject(account, {
    signal,
    contextLoader: loadWithDeadline,
  }).catch(() => null);
  if (!isActor(actor)) return undefined;
  return {
    url: httpUrl([...actor.urls, actor.id]),
    avatar: await actorAvatar(actor, loadWithDeadline),
  };
}

export function lookupFediverseProfile(
  account: string,
): Promise<FediverseProfile | undefined> {
  let profile = profiles.get(account);
  if (!profile) {
    profile = resolveProfile(account);
    profiles.set(account, profile);
  }
  return profile;
}
