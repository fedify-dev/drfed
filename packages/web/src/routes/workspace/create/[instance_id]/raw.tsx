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

/* eslint-disable unicorn/no-null -- Kobalte requires null for an empty selection. */

import { Select } from "@kobalte/core/select";
import { Title } from "@solidjs/meta";
import {
  type RouteDefinition,
  type RouteSectionProps,
  query,
} from "@solidjs/router";
import { clientOnly } from "@solidjs/start";
import { graphql } from "relay-runtime";
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import {
  createMutation,
  createPreloadedQuery,
  loadQuery,
  useRelayEnvironment,
} from "solid-relay";

import type { RawJsonEditorHandle } from "~/components/RawJsonEditor.tsx";
import { showToast } from "~/components/Toast.tsx";
import { actorLabel } from "~/label.ts";
import { type RawDiagnostic, parseRawJson } from "~/raw-json.ts";

import type { RawActorListQuery } from "./__generated__/RawActorListQuery.graphql.ts";
import type {
  RawPreviewLocalCreateMutation,
  RawPreviewLocalCreateMutation$data,
} from "./__generated__/RawPreviewLocalCreateMutation.graphql.ts";

import styles from "~/styles/form.module.css";
import objectStyles from "~/styles/object.module.css";
import rawStyles from "~/styles/raw.module.css";

// CodeMirror needs a DOM and is large, so only this page loads it, in the
// browser.
const RawJsonEditor = clientOnly(
  async () => import("~/components/RawJsonEditor.tsx"),
);

const rawActorListQuery = graphql`
  query RawActorListQuery($instanceId: ID!) {
    instance: node(id: $instanceId) {
      ... on Instance {
        id
        host
        actors(first: 100) {
          edges {
            node {
              handle
              iri
              id
            }
          }
        }
      }
    }
  }
`;

const rawPreviewLocalCreateMutation = graphql`
  mutation RawPreviewLocalCreateMutation($input: LocalCreateInput!) {
    previewLocalCreate(input: $input) {
      resultType: __typename
      ... on LocalCreatePreview {
        diagnostics {
          category
          severity
          path
          reason
          message
        }
      }
      ... on LocalWriteFailure {
        code
        message
        diagnostics {
          category
          severity
          path
          reason
          message
        }
      }
    }
  }
`;

const loadRawActorListQuery = query(
  (instanceId: string) =>
    loadQuery<RawActorListQuery>(useRelayEnvironment()(), rawActorListQuery, {
      instanceId,
    }),
  "RawActorListQuery",
);

export const route = {
  preload({ params }) {
    if (params.instance_id === undefined) {
      throw new Error("Missing instance_id route parameter.");
    }
    return loadRawActorListQuery(params.instance_id);
  },
} satisfies RouteDefinition;

interface ActorOption {
  readonly id: string;
  readonly label: string;
}

type Kind = "object" | "activity";

type EditorState = "Invalid JSON" | "Not validated" | "Validated" | "Rejected";

type PreviewResult = RawPreviewLocalCreateMutation$data["previewLocalCreate"];

type ServerDiagnostic = Extract<
  PreviewResult,
  { readonly resultType: "LocalCreatePreview" }
>["diagnostics"][number];

/** The input a preview read; its result holds only for this exact input. */
interface PreviewInput {
  readonly text: string;
  readonly actorId: string;
  readonly kind: Kind;
}

type PreviewOutcome =
  | {
      readonly type: "accepted";
      readonly diagnostics: readonly ServerDiagnostic[];
    }
  | {
      readonly type: "rejected";
      readonly code: string;
      readonly message: string;
      readonly diagnostics: readonly ServerDiagnostic[];
    }
  | { readonly type: "failed"; readonly message: string };

interface Preview {
  readonly input: PreviewInput;
  readonly outcome: PreviewOutcome;
}

const sameInput = (left: PreviewInput, right: PreviewInput): boolean =>
  left.text === right.text &&
  left.actorId === right.actorId &&
  left.kind === right.kind;

const toOutcome = (result: PreviewResult): PreviewOutcome => {
  if (result.resultType === "LocalCreatePreview") {
    return { type: "accepted", diagnostics: result.diagnostics };
  }
  if (result.resultType === "LocalWriteFailure") {
    return {
      type: "rejected",
      code: result.code,
      message: result.message,
      diagnostics: result.diagnostics,
    };
  }
  return { type: "failed", message: "Unknown preview result." };
};

const describeFailure = (outcome: PreviewOutcome): string => {
  if (outcome.type === "rejected") {
    return `${outcome.code}: ${outcome.message}`;
  }
  if (outcome.type === "failed") {
    return `Unable to validate: ${outcome.message}`;
  }
  return "";
};

export default function CreateRawPage(props: RouteSectionProps) {
  const data = createPreloadedQuery<RawActorListQuery>(
    rawActorListQuery,
    () => {
      if (props.params.instance_id === undefined) {
        throw new Error("Missing instance_id route parameter.");
      }
      return loadRawActorListQuery(props.params.instance_id);
    },
  );

  const actorOptions = (): ActorOption[] =>
    (data()?.instance?.actors?.edges ?? []).map(({ node }) => ({
      id: node.id,
      label: actorLabel(node),
    }));
  const [currentActor, setCurrentActor] = createSignal<ActorOption | null>(
    null,
  );
  // The page stays mounted when only instance_id changes, so a choice made on
  // another instance must not outlive that instance's actor list.
  const selectedActor = (): ActorOption | null => {
    const options = actorOptions();
    const chosen = currentActor();
    return (
      options.find((option) => option.id === chosen?.id) ?? options[0] ?? null
    );
  };
  const [kind, setKind] = createSignal<Kind>("object");

  const [text, setText] = createSignal("");
  const [editor, setEditor] = createSignal<RawJsonEditorHandle>();
  const parsed = createMemo(() => parseRawJson(text()));
  const localDiagnostics = (): readonly RawDiagnostic[] => {
    const result = parsed();
    return result.ok ? [] : [result.diagnostic];
  };

  const currentInput = (): PreviewInput | null => {
    const actor = selectedActor();
    return actor === null
      ? null
      : { text: text(), actorId: actor.id, kind: kind() };
  };
  const [preview, setPreview] = createSignal<Preview | null>(null);
  // Any change to the text, the actor, or the kind discards the last
  // preview, since the server did not read the new input.
  const currentOutcome = (): PreviewOutcome | null => {
    const last = preview();
    const input = currentInput();
    return last !== null && input !== null && sameInput(last.input, input)
      ? last.outcome
      : null;
  };
  const state = (): EditorState => {
    const result = parsed();
    if (!result.ok && result.diagnostic.source === "syntax") {
      return "Invalid JSON";
    }
    const outcome = currentOutcome();
    if (outcome?.type === "accepted") return "Validated";
    if (outcome?.type === "rejected") return "Rejected";
    return "Not validated";
  };
  const serverDiagnostics = (): readonly ServerDiagnostic[] => {
    const outcome = currentOutcome();
    return outcome === null || outcome.type === "failed"
      ? []
      : outcome.diagnostics;
  };

  const [commitPreview, isValidating] =
    createMutation<RawPreviewLocalCreateMutation>(
      rawPreviewLocalCreateMutation,
    );
  // A preview can finish after the page has been left or after a newer
  // preview has started; only the newest one may set the result.
  let active = true;
  let latestRequest = 0;
  onCleanup(() => {
    active = false;
  });

  const validate = () => {
    const result = parsed();
    const input = currentInput();
    if (!result.ok || input === null || isValidating()) return;
    latestRequest += 1;
    const request = latestRequest;
    const settle = (outcome: PreviewOutcome) => {
      if (active && request === latestRequest) setPreview({ input, outcome });
    };
    commitPreview({
      variables: {
        input: {
          actorId: input.actorId,
          document: result.value,
          resources: [{ path: [], kind: input.kind }],
        },
      },
      onCompleted(response, errors) {
        if (errors != null && errors.length > 0) {
          settle({
            type: "failed",
            message: errors.map((error) => error.message).join("\n"),
          });
          return;
        }
        settle(toOutcome(response.previewLocalCreate));
      },
      onError(error) {
        settle({ type: "failed", message: error.message });
      },
    });
  };

  return (
    <Show
      when={data()?.instance}
      fallback={
        <main class={styles.page}>
          <p role="alert">Instance not found.</p>
        </main>
      }
    >
      {(instance) => (
        <main class={styles.page}>
          <Title>Create from Raw JSON</Title>
          <section
            class={`${styles.panel} ${rawStyles.panel}`}
            aria-labelledby="create-raw-title"
          >
            <header class={styles.header}>
              <h1 id="create-raw-title">Create from Raw JSON</h1>
              <p>Selected Instance: {instance().host}</p>
            </header>

            <form
              class={styles.form}
              aria-busy={isValidating()}
              onSubmit={(event) => {
                event.preventDefault();
                validate();
              }}
            >
              <div class={objectStyles.identity}>
                <Select<ActorOption>
                  class={styles.field}
                  value={selectedActor()}
                  onChange={setCurrentActor}
                  optionValue="id"
                  optionTextValue="label"
                  placeholder="Select Handle"
                  options={actorOptions()}
                  itemComponent={(itemProps) => (
                    <Select.Item
                      class={objectStyles.option}
                      item={itemProps.item}
                    >
                      <Select.ItemLabel>
                        {itemProps.item.rawValue.label}
                      </Select.ItemLabel>
                      <Select.ItemIndicator aria-hidden="true">
                        ✓
                      </Select.ItemIndicator>
                    </Select.Item>
                  )}
                >
                  <Select.Label class={objectStyles.label}>Actor</Select.Label>
                  <Select.Trigger
                    class={`${styles.input} ${objectStyles.control} ${objectStyles.trigger}`}
                    type="button"
                  >
                    <Select.Value<ActorOption>>
                      {(selectState) => selectState.selectedOption().label}
                    </Select.Value>
                    <Select.Icon aria-hidden="true">▾</Select.Icon>
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Content class={objectStyles.selectContent}>
                      <Select.Listbox class={objectStyles.listbox} />
                    </Select.Content>
                  </Select.Portal>
                </Select>

                <label class={styles.field}>
                  <span class={objectStyles.label}>Kind</span>
                  <select
                    class={`${styles.input} ${objectStyles.control}`}
                    value={kind()}
                    onChange={(event) => {
                      setKind(
                        event.currentTarget.value === "activity"
                          ? "activity"
                          : "object",
                      );
                    }}
                  >
                    <option value="object">Object</option>
                    <option value="activity">Activity</option>
                  </select>
                </label>
              </div>

              <RawJsonEditor
                initialText=""
                label="JSON-LD document"
                diagnostics={localDiagnostics()}
                onChange={setText}
                onReady={setEditor}
                onByteOrderMarkRemoved={() => {
                  showToast(
                    "Removed the byte order mark at the start of the pasted text.",
                    "success",
                  );
                }}
                fallback={<div class={rawStyles.editor} aria-busy="true" />}
              />

              <ul class={rawStyles.diagnostics} aria-label="Local diagnostics">
                <For each={localDiagnostics()}>
                  {(diagnostic) => (
                    <li class={rawStyles.diagnostic}>
                      <span class={rawStyles.meta}>
                        {`${diagnostic.source} ${diagnostic.severity}`}
                      </span>{" "}
                      {diagnostic.message}
                    </li>
                  )}
                </For>
              </ul>

              <div class={rawStyles.status}>
                <output class={rawStyles.state}>
                  {state()}
                  <Show when={state() === "Validated"}>
                    {serverDiagnostics().length === 1
                      ? " (1 warning)"
                      : ` (${serverDiagnostics().length} warnings)`}
                  </Show>
                </output>
                <div class={rawStyles.actions}>
                  <button
                    class={`${objectStyles.reset} ${rawStyles.format}`}
                    type="button"
                    title="Shift+Alt+F"
                    aria-keyshortcuts="Shift+Alt+F"
                    disabled={
                      editor() === undefined || state() === "Invalid JSON"
                    }
                    onClick={() => editor()?.format()}
                  >
                    Format
                  </button>
                  <button
                    class={styles.button}
                    type="submit"
                    disabled={
                      !parsed().ok || selectedActor() === null || isValidating()
                    }
                  >
                    {isValidating() ? "Validating…" : "Validate"}
                  </button>
                </div>
              </div>

              <Show
                when={(() => {
                  const outcome = currentOutcome();
                  return outcome === null || outcome.type === "accepted"
                    ? null
                    : outcome;
                })()}
              >
                {(outcome) => (
                  <p class={`${styles.notice} ${styles.error}`} role="alert">
                    {describeFailure(outcome())}
                  </p>
                )}
              </Show>

              <ul class={rawStyles.diagnostics} aria-label="Server diagnostics">
                <For each={serverDiagnostics()}>
                  {(diagnostic) => (
                    <li
                      class={`${rawStyles.diagnostic} ${diagnostic.severity === "warning" ? rawStyles.warning : ""}`}
                    >
                      <span class={rawStyles.meta}>
                        {`${diagnostic.severity} ${diagnostic.category} ${diagnostic.reason} at ${JSON.stringify(diagnostic.path)}`}
                      </span>{" "}
                      {diagnostic.message}
                    </li>
                  )}
                </For>
              </ul>
            </form>
          </section>
        </main>
      )}
    </Show>
  );
}
