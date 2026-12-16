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

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { type TestContext, test } from "node:test";
import { promisify } from "node:util";

const execute = promisify(execFile);

async function fixture(context: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "drfed-adr-"));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  async function git(...args: string[]) {
    const { stdout } = await execute("git", args, { cwd, env });
    return stdout.trim();
  }
  async function write(path: string, content: string) {
    await writeFile(join(cwd, path), content);
  }
  async function check(expectedStatus: 0 | 1) {
    const result = await execute(process.execPath, ["scripts/check-adr.mts"], {
      cwd,
      env,
    }).then(
      ({ stderr }) => ({ status: 0, stderr }),
      (error: unknown) => {
        const failure = error as { code?: unknown; stderr?: string };
        return { status: failure.code, stderr: failure.stderr ?? "" };
      },
    );
    assert.equal(result.status, expectedStatus, result.stderr);
    return result.stderr;
  }
  await Promise.all([
    mkdir(join(cwd, "scripts")),
    mkdir(join(cwd, "docs/adr"), { recursive: true }),
  ]);
  await copyFile(
    new URL("./check-adr.mts", import.meta.url),
    join(cwd, "scripts/check-adr.mts"),
  );
  await git("init", "-b", "main");
  await git("config", "user.name", "ADR fixture");
  await git("config", "user.email", "adr@example.test");
  await write("docs/adr/README.md", "# ADRs\n");
  await git("add", "docs/adr/README.md");
  await git("commit", "-m", "Initialize");
  return { git, write, check };
}

test("prefers main and orders merges by first parent", async (context) => {
  const { git, write, check } = await fixture(context);
  const first = "docs/adr/7314-existing.md";
  const second = "docs/adr/7314-earlier-draft.md";

  await git("switch", "-c", "second");
  await write(second, "# ADR 7314: Second\n");
  await git("add", second);
  await git("commit", "--date=2001-01-01T00:00:00Z", "-m", "Propose second");
  assert.equal(await check(0), "");
  await git("switch", "main");
  await git("switch", "-c", "first");
  await write(first, "# ADR 7314: First\n");
  await git("add", first);
  await git("commit", "--date=2026-01-01T00:00:00Z", "-m", "Propose first");
  await git("switch", "main");
  await git("merge", "--no-ff", "first", "-m", "Merge first");
  const firstMerge = await git("rev-parse", "--short=12", "HEAD");
  await git("switch", "second");
  await git("merge", "--no-ff", "main", "-m", "Merge upstream into second");
  assert.match(await check(1), /Keep docs\/adr\/7314-existing\.md/u);

  await git("switch", "main");
  await git("merge", "--no-ff", "second", "-m", "Merge second");
  await write(
    "docs/adr/README.md",
    "[ADR 7314](./7314-earlier-draft.md#decision)\n",
  );
  await write(first, "# ADR 7314: First\n\nrelated: ./7314-earlier-draft.md\n");
  await write("docs/notes.md", "Based on ADR 7314.\n");
  const diagnostic = await check(1);
  assert.match(diagnostic, /Duplicate ADR number 7314/u);
  assert.match(diagnostic, /Keep docs\/adr\/7314-existing\.md/u);
  assert.ok(diagnostic.includes(`(${firstMerge})`), diagnostic);
  assert.match(diagnostic, /Renumber docs\/adr\/7314-earlier-draft\.md/u);
  assert.match(diagnostic, /docs\/adr\/README\.md:1/u);
  assert.match(diagnostic, /docs\/adr\/7314-existing\.md:3/u);
  assert.match(diagnostic, /docs\/notes\.md:1/u);
  assert.doesNotMatch(diagnostic, /docs\/adr\/7314-earlier-draft\.md:1/u);
});

test("asks for a decision when both ADRs land together", async (context) => {
  const { git, write, check } = await fixture(context);
  await write("docs/adr/7314-existing.md", "# ADR 7314: First\n");
  await write("docs/adr/7314-earlier-draft.md", "# ADR 7314: Second\n");
  await git("add", "docs/adr");
  await git("commit", "-m", "Introduce both ADRs");
  const diagnostic = await check(1);
  assert.match(diagnostic, /Agree which file should keep this number/u);
  assert.doesNotMatch(diagnostic, /^ {2}Keep /mu);
});
