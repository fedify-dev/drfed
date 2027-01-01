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
  A,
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
import { instanceResourceHref, resourceHref } from "~/resource.ts";

import type { RawActorListQuery } from "./__generated__/RawActorListQuery.graphql.ts";
import type {
  RawCommitLocalCreateMutation,
  RawCommitLocalCreateMutation$data,
} from "./__generated__/RawCommitLocalCreateMutation.graphql.ts";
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
  { lazy: true },
);

const rawActorListQuery = graphql`
  query RawActorListQuery($instanceId: ID!) {
    instance: node(id: $instanceId) {
      ... on Instance {
        id
        host
        localInstance {
          slug
        }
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
        token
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

const rawCommitLocalCreateMutation = graphql`
  mutation RawCommitLocalCreateMutation(
    $input: LocalCreateInput!
    $previewToken: String!
  ) {
    commitLocalCreate(input: $input, previewToken: $previewToken) {
      resultType: __typename
      ... on LocalCreateCommit {
        resources {
          iri
          resource {
            id
          }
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

type EditorState =
  | "Invalid JSON"
  | "Not validated"
  | "Validated"
  | "Rejected"
  | "Saved";

type PreviewResult = RawPreviewLocalCreateMutation$data["previewLocalCreate"];

type CommitResult = RawCommitLocalCreateMutation$data["commitLocalCreate"];

type LocalCreateInput = RawPreviewLocalCreateMutation["variables"]["input"];

type ServerDiagnostic = Extract<
  PreviewResult,
  { readonly resultType: "LocalCreatePreview" }
>["diagnostics"][number];

type PreviewOutcome =
  | {
      readonly type: "accepted";
      readonly diagnostics: readonly ServerDiagnostic[];
      /** The exact input the preview read, to commit unchanged. */
      readonly request: LocalCreateInput;
      readonly token: string;
    }
  | {
      readonly type: "rejected";
      readonly code: string;
      readonly message: string;
      readonly diagnostics: readonly ServerDiagnostic[];
    }
  | { readonly type: "failed"; readonly message: string };

interface Preview {
  readonly revision: number;
  readonly outcome: PreviewOutcome;
}

const toOutcome = (
  result: PreviewResult,
  request: LocalCreateInput,
): PreviewOutcome => {
  if (result.resultType === "LocalCreatePreview") {
    return {
      type: "accepted",
      diagnostics: result.diagnostics,
      request,
      token: result.token,
    };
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

type SaveOutcome =
  | { readonly type: "saved"; readonly id: string; readonly iri: string }
  | {
      readonly type: "rejected";
      readonly code: string;
      readonly message: string;
      readonly diagnostics: readonly ServerDiagnostic[];
    }
  // No answer arrived, so the save may or may not have happened.
  | { readonly type: "unknown"; readonly message: string };

interface Save {
  readonly revision: number;
  readonly outcome: SaveOutcome;
}

const toSaveOutcome = (result: CommitResult): SaveOutcome => {
  if (result.resultType === "LocalCreateCommit") {
    // The root is the only new resource, and the commit lists it last.
    const root = result.resources.at(-1);
    if (root !== undefined) {
      return { type: "saved", id: root.resource.id, iri: root.iri };
    }
  }
  if (result.resultType === "LocalWriteFailure") {
    return {
      type: "rejected",
      code: result.code,
      message: result.message,
      diagnostics: result.diagnostics,
    };
  }
  return { type: "unknown", message: "Unknown save result." };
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

const saveFailureAdvice: Readonly<Record<string, string>> = {
  concurrent_write: "Save again.",
  // After a save that got no answer, this usually means that save worked,
  // and validating again would save the document a second time.
  resource_conflict:
    "Check the instance's resources first: validating again and saving " +
    "creates another resource.",
};

const describeSaveFailure = (outcome: SaveOutcome): string => {
  if (outcome.type === "rejected") {
    const advice =
      saveFailureAdvice[outcome.code] ?? "Validate again before saving.";
    return `${outcome.code}: ${outcome.message}  ${advice}`;
  }
  if (outcome.type === "unknown") {
    return `The save may or may not have completed: ${outcome.message}  Check the instance's resources before saving again; saving this validation again cannot create a second resource.`;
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

  // Every change to text, actor, or kind advances the revision so a
  // discarded preview or save never reappears if the earlier input is
  // later restored.
  let nextRevision = 0;
  const inputRevision = createMemo((previous: number | undefined) => {
    void text();
    void selectedActor()?.id;
    void kind();
    if (previous === undefined) return 0;
    nextRevision += 1;
    return nextRevision;
  });
  const [preview, setPreview] = createSignal<Preview | null>(null);
  const [save, setSave] = createSignal<Save | null>(null);
  // A save result, like a preview, describes only the input it was for.
  const currentSave = (): SaveOutcome | null => {
    const last = save();
    return last !== null && last.revision === inputRevision()
      ? last.outcome
      : null;
  };
  // Any change to the text, the actor, or the kind discards the last
  // preview, since the server did not read the new input.
  const currentOutcome = (): PreviewOutcome | null => {
    const last = preview();
    return last !== null && last.revision === inputRevision()
      ? last.outcome
      : null;
  };
  const state = (): EditorState => {
    const result = parsed();
    if (!result.ok && result.diagnostic.source === "syntax") {
      return "Invalid JSON";
    }
    if (currentSave()?.type === "saved") return "Saved";
    const outcome = currentOutcome();
    if (outcome?.type === "accepted") return "Validated";
    if (outcome?.type === "rejected") return "Rejected";
    return "Not validated";
  };
  const serverDiagnostics = (): readonly ServerDiagnostic[] => {
    const saved = currentSave();
    if (saved?.type === "rejected") return saved.diagnostics;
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
    const actor = selectedActor();
    if (
      !result.ok ||
      actor === null ||
      isValidating() ||
      isSaving() ||
      currentSave()?.type === "unknown"
    ) {
      return;
    }
    // A new preview replaces whatever the last save of this input said.
    setSave(null);
    const revision = inputRevision();
    latestRequest += 1;
    const request = latestRequest;
    const settle = (outcome: PreviewOutcome) => {
      if (active && request === latestRequest && revision === inputRevision()) {
        setPreview({ revision, outcome });
      }
    };
    const variables: LocalCreateInput = {
      actorId: actor.id,
      document: result.value,
      resources: [{ path: [], kind: kind() }],
    };
    commitPreview({
      variables: { input: variables },
      onCompleted(response, errors) {
        if (errors != null && errors.length > 0) {
          settle({
            type: "failed",
            message: errors.map((error) => error.message).join("\n"),
          });
          return;
        }
        settle(toOutcome(response.previewLocalCreate, variables));
      },
      onError(error) {
        settle({ type: "failed", message: error.message });
      },
    });
  };

  const [commitSave, isSaving] = createMutation<RawCommitLocalCreateMutation>(
    rawCommitLocalCreateMutation,
  );
  const canSave = (): boolean =>
    currentOutcome()?.type === "accepted" &&
    currentSave()?.type !== "saved" &&
    !isValidating() &&
    !isSaving();

  const saveDocument = () => {
    const last = preview();
    const outcome = currentOutcome();
    if (last === null || outcome?.type !== "accepted" || !canSave()) return;
    const { revision } = last;
    const host = data()?.instance?.host;
    // A save is a write, so its result is always told, even after the page
    // has been left or the text has changed.
    const settle = (result: SaveOutcome) => {
      if (result.type === "saved") {
        showToast(`Saved ${result.iri}.`, "success");
      } else if (result.type === "rejected") {
        showToast(`Unable to save on ${host}: ${result.message}`, "fail");
      } else {
        showToast(`The save on ${host} may not have completed.`, "fail");
      }
      if (!active) return;
      setSave({ revision, outcome: result });
      // A rejected commit consumed or outdated the preview, except a
      // deadlock, which the server says the same preview may retry.
      if (result.type === "rejected" && result.code !== "concurrent_write") {
        setPreview(null);
      }
    };
    commitSave({
      variables: { input: outcome.request, previewToken: outcome.token },
      onCompleted(response, errors) {
        if (errors != null && errors.length > 0) {
          settle({
            type: "unknown",
            message: errors.map((error) => error.message).join("\n"),
          });
          return;
        }
        settle(toSaveOutcome(response.commitLocalCreate));
      },
      onError(error) {
        settle({ type: "unknown", message: error.message });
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
                initialText={text()}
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
                  <Show
                    when={
                      state() === "Validated" && serverDiagnostics().length > 0
                    }
                  >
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
                      !parsed().ok ||
                      selectedActor() === null ||
                      isValidating() ||
                      isSaving() ||
                      currentSave()?.type === "saved" ||
                      currentSave()?.type === "unknown"
                    }
                  >
                    {isValidating() ? "Validating…" : "Validate"}
                  </button>
                  <button
                    class={styles.button}
                    type="button"
                    disabled={!canSave()}
                    onClick={saveDocument}
                  >
                    {isSaving() ? "Saving…" : "Save"}
                  </button>
                </div>
              </div>
              <p class={styles.hint}>
                Validate checks the document on the server without saving it.
                Save creates it as validated.
              </p>

              <Show
                when={(() => {
                  const saved = currentSave();
                  return saved?.type === "saved" ? saved : null;
                })()}
              >
                {(saved) => (
                  <output class={`${styles.notice} ${styles.success}`}>
                    Saved as{" "}
                    <A
                      href={(() => {
                        const slug = instance().localInstance?.slug;
                        return slug === undefined
                          ? resourceHref(saved().id)
                          : instanceResourceHref(slug, saved().id);
                      })()}
                    >
                      {saved().iri}
                    </A>
                    .
                  </output>
                )}
              </Show>

              <Show
                when={(() => {
                  const saved = currentSave();
                  return saved === null || saved.type === "saved"
                    ? null
                    : saved;
                })()}
              >
                {(saved) => (
                  <div class={`${styles.notice} ${styles.error}`} role="alert">
                    <p>{describeSaveFailure(saved())}</p>
                    <Show when={saved().type === "unknown"}>
                      <button
                        class={objectStyles.reset}
                        type="button"
                        disabled={isValidating() || isSaving()}
                        onClick={() => {
                          setSave(null);
                          setPreview(null);
                        }}
                      >
                        Start a new validation
                      </button>
                    </Show>
                  </div>
                )}
              </Show>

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
