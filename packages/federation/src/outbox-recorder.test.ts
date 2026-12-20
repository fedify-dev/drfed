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

import { InProcessMessageQueue } from "@fedify/fedify";

type EnqueueOptions = Parameters<InProcessMessageQueue["enqueue"]>[1];

const isOutboxMessage = (message: unknown): boolean =>
  typeof message === "object" &&
  message != null &&
  (message as { type?: unknown }).type === "outbox";

/**
 * A queue no worker takes from, which keeps the outbox messages it accepts and
 * refuses the first few it is given.  Pass it with `manuallyStartQueue`, so
 * that what it accepts stays where a test can count it.
 */
export class OutboxRecorder extends InProcessMessageQueue {
  /** The outbox messages accepted, in the order they were given. */
  readonly outbox: unknown[] = [];
  #refusals: number;

  /**
   * @param refusals How many hand-overs of outbox messages to refuse before
   *                 accepting any.
   */
  constructor(refusals = 0) {
    super();
    this.#refusals = refusals;
  }

  #accept(messages: readonly unknown[]): void {
    const outbox = messages.filter(isOutboxMessage);
    if (outbox.length > 0 && this.#refusals > 0) {
      this.#refusals -= 1;
      throw new Error("The queue is unavailable.");
    }
    this.outbox.push(...outbox);
  }

  override async enqueue(
    message: unknown,
    options?: EnqueueOptions,
  ): Promise<void> {
    this.#accept([message]);
    await super.enqueue(message, options);
  }

  override async enqueueMany(
    messages: readonly unknown[],
    options?: EnqueueOptions,
  ): Promise<void> {
    this.#accept(messages);
    await super.enqueueMany(messages, options);
  }
}
