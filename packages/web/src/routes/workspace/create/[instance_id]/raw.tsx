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

import { Title } from "@solidjs/meta";
import { clientOnly } from "@solidjs/start";
import { For, createMemo, createSignal } from "solid-js";

import { type RawDiagnostic, parseRawJson } from "~/raw-json.ts";

import styles from "~/styles/form.module.css";
import rawStyles from "~/styles/raw.module.css";

// CodeMirror needs a DOM and is large, so only this page loads it, in the
// browser.
const RawJsonEditor = clientOnly(
  async () => import("~/components/RawJsonEditor.tsx"),
);

type EditorState = "Invalid JSON" | "Not validated";

export default function CreateRawPage() {
  const [text, setText] = createSignal("");
  const parsed = createMemo(() => parseRawJson(text()));
  const diagnostics = (): readonly RawDiagnostic[] => {
    const result = parsed();
    return result.ok ? [] : [result.diagnostic];
  };
  const state = (): EditorState => {
    const result = parsed();
    return !result.ok && result.diagnostic.source === "syntax"
      ? "Invalid JSON"
      : "Not validated";
  };

  return (
    <main class={styles.page}>
      <Title>Create from Raw JSON</Title>
      <section
        class={`${styles.panel} ${rawStyles.panel}`}
        aria-labelledby="create-raw-title"
      >
        <header class={styles.header}>
          <h1 id="create-raw-title">Create from Raw JSON</h1>
          <p>Paste or write a complete JSON-LD document.</p>
        </header>

        <div class={styles.form}>
          <RawJsonEditor
            initialText=""
            label="JSON-LD document"
            diagnostics={diagnostics()}
            onChange={setText}
            fallback={<div class={rawStyles.editor} aria-busy="true" />}
          />

          <div class={rawStyles.status}>
            <output class={rawStyles.state}>{state()}</output>
          </div>

          <ul class={rawStyles.diagnostics} aria-label="Diagnostics">
            <For each={diagnostics()}>
              {(diagnostic) => (
                <li
                  class={`${rawStyles.diagnostic} ${diagnostic.severity === "warning" ? rawStyles.warning : ""}`}
                >
                  <span class={rawStyles.meta}>
                    {diagnostic.source} {diagnostic.severity}
                  </span>{" "}
                  {diagnostic.message}
                </li>
              )}
            </For>
          </ul>
        </div>
      </section>
    </main>
  );
}
