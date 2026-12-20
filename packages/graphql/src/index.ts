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

import { generatePreviewKey } from "@drfed/federation/local-write";
import { canonicalHostname } from "@drfed/federation/origin";
import type { Database } from "@drfed/models";
import type { Federation } from "@fedify/fedify";
import { getYogaLogger } from "@logtape/graphql-yoga";
import { getLogger } from "@logtape/logtape";
import type { Transport } from "@upyo/core";
import { MockTransport } from "@upyo/mock";
import {
  type YogaServerInstance,
  createYoga,
  useExecutionCancellation,
} from "graphql-yoga";

import { hashSecret } from "./auth/hash.ts";
import type { ServerContext, UserContext } from "./builder.ts";
import type { OperationTracker } from "./operations.ts";
import { schema } from "./schema.ts";

export type { OperationTracker } from "./operations.ts";
/**
 * Options for Yoga server.
 */
export interface YogaServerOptions {
  /** Runtime shutdown cancellation, combined with each request signal. */
  shutdownSignal?: AbortSignal | undefined;

  /**
   * Track context loading and field resolvers until their actual work settles,
   * including resolvers still running after Yoga cancels the HTTP response.
   */
  trackOperation?: OperationTracker | undefined;

  /**
   * Email sending services.
   */
  mailer?: Transport | undefined;

  /**
   * The address login mail is sent from.  Defaults to `noreply@` at the root
   * origin's host name.
   */
  emailFrom?: string | undefined;

  /**
   * Origins for login.
   */
  loginOrigins: ReadonlySet<string>;

  /**
   * The root origin of this deployment.  Every instance is served from a
   * subdomain of it, so `https://drfed.net` puts the instance `foo-bar` at
   * `https://foo-bar.drfed.net`.  Required: there is no sensible default for
   * installed software, and guessing one would silently hand out subdomains
   * of somebody else's domain.
   */
  rootOrigin: URL;
}

/**
 * Creates a Yoga server instance with the provided schema and context.
 * @param {Database} db The database instance.
 * @param {Federation<unknown>} federation The federation instance.  It must
 *        already have every dispatcher registered (see `createFederation()`
 *        in `@drfed/federation`); this function only stores it in
 *        the resolver context and never mutates it, so the same instance can
 *        be shared by several servers.
 * @param {YogaServerOptions} rawOptions Options for server.
 * @returns A `YogaServerInstance` configured with the schema and context for
 *          handling GraphQL requests.
 */
export function createYogaServer(
  db: Database,
  federation: Federation<unknown>,
  rawOptions: YogaServerOptions,
): YogaServerInstance<ServerContext, UserContext> {
  const options = fillOptions(rawOptions);
  let previewKey: Promise<CryptoKey> | undefined;
  const loadPreviewKey = () => (previewKey ??= generatePreviewKey());
  return createYoga({
    cors: false,
    async context(ctx) {
      const loadContext = async (): Promise<UserContext> => {
        const anonymous = {
          db,
          federation,
          previewKey: loadPreviewKey,
          request: ctx.request,
          ...options,
          operationSignal:
            rawOptions.shutdownSignal == null
              ? ctx.request.signal
              : AbortSignal.any([
                  ctx.request.signal,
                  rawOptions.shutdownSignal,
                ]),
        };
        const accessToken = getAccessToken(ctx.request.headers);
        if (accessToken == null) {
          return anonymous;
        }
        const authenticated = await findSession(accessToken, db);
        if (authenticated == null) {
          return anonymous;
        }
        const { account, ...session } = authenticated;
        return { ...anonymous, session, account };
      };
      return rawOptions.trackOperation == null
        ? await loadContext()
        : await rawOptions.trackOperation(loadContext);
    },
    plugins: [useExecutionCancellation()],
    schema,
    logging: getYogaLogger(),
  });
}

function mockTransport() {
  logger.warn(
    "Without `mailer` option, use default `MockTransport` as mailer. " +
      "With default `MockTransport`, you can't read any mails.",
  );
  return new MockTransport();
}

const fillOptions = (
  opt: YogaServerOptions,
): Omit<ServerContext, "db" | "request" | "federation" | "previewKey"> => {
  const loginOrigins = new Set<string>();

  for (const loginOrigin of opt.loginOrigins) {
    const url = new URL(loginOrigin);
    url.hostname = canonicalHostname(url);
    loginOrigins.add(url.origin);
  }

  return {
    shutdownSignal: opt.shutdownSignal,
    trackOperation: opt.trackOperation,
    mailer: opt.mailer ?? mockTransport(),
    // Derived from the deployment's own domain rather than the project's, so
    // that the operator's mail server is authorized to send it.  A From address
    // at drfed.org would fail the SPF and DMARC checks of every deployment but
    // the project's own, and the login mail would be rejected or junked.
    emailFrom: opt.emailFrom ?? `noreply@${canonicalHostname(opt.rootOrigin)}`,
    loginOrigins,
    rootOrigin: opt.rootOrigin,
  };
};

const getAccessToken = (headers: Headers) =>
  /^Bearer (?<token>[^\s]+)$/u.exec(headers.get("Authorization") ?? "")?.groups
    ?.token ?? null;

const findSession = async (accessToken: string, db: Database) =>
  await db.query.sessions.findFirst({
    where: {
      tokenHash: await hashSecret(accessToken),
      expires: { gt: Temporal.Now.instant() },
    },
    with: { account: true },
  });

const logger = getLogger(["drfed", "graphql", "yoga"]);
