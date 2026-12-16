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

// oxlint-disable no-await-in-loop, no-console
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { basename } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = "docs/adr";
const groups = new Map<string, string[]>();

for (const entry of (
  await readdir(new URL("../docs/adr/", import.meta.url), {
    withFileTypes: true,
  })
).sort((left, right) => left.name.localeCompare(right.name))) {
  const number = /^(?<number>\d{4})-.+\.md$/u.exec(entry.name)?.groups?.number;
  if (!entry.isFile() || number == null) continue;
  const paths = groups.get(number) ?? [];
  paths.push(`${directory}/${entry.name}`);
  groups.set(number, paths);
}

const duplicates = [...groups].filter(([, paths]) => paths.length > 1);
if (duplicates.length === 0) process.exit(0);

const execFileAsync = promisify(execFile);
async function git(
  args: string[],
  emptyOnNoMatch = false,
): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["--literal-pathspecs", ...args],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    return stdout;
  } catch (error) {
    if (emptyOnNoMatch && (error as { code?: unknown }).code === 1) return "";
    return undefined;
  }
}

let main: string | undefined;
for (const ref of [
  "refs/remotes/fedify-dev/main",
  "refs/remotes/origin/main",
  "refs/heads/main",
]) {
  if ((await git(["rev-parse", "--verify", "--quiet", ref])) !== undefined) {
    main = ref;
    break;
  }
}
const shallow =
  (await git(["rev-parse", "--is-shallow-repository"]))?.trim() === "true";

async function recommend(
  paths: string[],
): Promise<{ keep: string; reason: string } | undefined> {
  for (const ref of [main, "HEAD"]) {
    if (ref == null) continue;
    const tree = await git([
      "ls-tree",
      "-z",
      "--name-only",
      "-r",
      ref,
      "--",
      ...paths,
    ]);
    if (tree == null) continue;
    const candidates = tree.split("\0").filter(Boolean);
    if (candidates.length === 0) continue;
    if (candidates.length === 1) {
      return {
        keep: candidates[0]!,
        reason: `it is the only one present in ${ref}`,
      };
    }
    if (shallow) return undefined;

    // Compare the first introduction of each path on the first-parent chain.
    // A merge's diff against its first parent shows what landed in that merge.
    const history = await git([
      "log",
      "--first-parent",
      "--diff-merges=first-parent",
      "--reverse",
      "--no-renames",
      "--no-notes",
      "--no-show-signature",
      "--diff-filter=A",
      "--name-only",
      "-z",
      "--format=%x00%H",
      ref,
      "--",
      ...candidates,
    ]);
    const firstAdditions = history
      ?.slice(1)
      .split("\0\0")
      .map((commit) => {
        const [hash, ...names] = commit.split("\0");
        return {
          hash,
          paths: names.map((name) => name.replace(/^\n/u, "")).filter(Boolean),
        };
      })
      .find((commit) => commit.paths.length > 0);
    if (firstAdditions?.paths.length !== 1) return undefined;
    return {
      keep: firstAdditions.paths[0]!,
      reason: `it landed first on ${ref} (${firstAdditions.hash?.slice(0, 12)})`,
    };
  }
  return undefined;
}

async function printReferences(
  number: string,
  paths: string[],
  rename: string[],
): Promise<void> {
  const stems = rename.map((path) => basename(path, ".md"));
  const renamedFile = new RegExp(
    `(?<![\\w-])(?:${stems.map((stem) => RegExp.escape(stem)).join("|")})(?![\\w-])`,
    "u",
  );
  const citation = new RegExp(`\\bADR ${number}\\b`, "u");
  const results = await git(
    [
      "grep",
      "-n",
      "-z",
      "-I",
      "--untracked",
      "--color=never",
      "-F",
      ...[...stems, `ADR ${number}`].flatMap((term) => ["-e", term]),
      "--",
      ".",
    ],
    true,
  );
  if (results == null) {
    console.error(
      "  Could not search for references. Search for the old filenames and ADR number.",
    );
    return;
  }

  const links: string[] = [];
  const citations: string[] = [];
  // With -z, Git separates the path, line number, and content with NULs.
  for (const match of results.matchAll(
    // oxlint-disable-next-line no-control-regex
    /(?<path>[^\0]+)\0(?<line>\d+)\0(?<content>[^\n]*)\n/gu,
  )) {
    const { path = "", line, content = "" } = match.groups ?? {};
    const location = `    ${path}:${line}  ${content.trim()}`;
    if (renamedFile.test(content)) {
      links.push(location);
    } else if (
      citation.test(content) &&
      !(paths.includes(path) && content.startsWith(`# ADR ${number}:`))
    ) {
      citations.push(location);
    }
  }
  if (links.length > 0) {
    console.error(
      `  Check these references when renaming files:\n${links.join("\n")}`,
    );
  }
  if (citations.length > 0) {
    console.error(
      `  Check which decision these ADR number references mean:\n${citations.join("\n")}`,
    );
  }
  if (links.length === 0 && citations.length === 0) {
    console.error("  No references to update found in the working tree.");
  }
}

for (const [number, paths] of duplicates) {
  const recommendation = await recommend(paths);
  const rename = paths.filter((path) => path !== recommendation?.keep);
  console.error(
    `Duplicate ADR number ${number}:\n${paths.map((path) => `  ${path}`).join("\n")}`,
  );
  if (recommendation == null) {
    console.error("  Git history does not establish which ADR landed first.");
    if (shallow) {
      console.error("  Fetch the full Git history and rerun this check.");
    }
    console.error(
      "  Agree which file should keep this number before renumbering the others.",
    );
  } else {
    console.error(
      `  Keep ${recommendation.keep} because ${recommendation.reason}.`,
    );
    for (const path of rename) console.error(`  Renumber ${path}.`);
  }
  console.error(
    "  Use an unused four-digit number and update both the filename and the H1 heading.",
  );
  await printReferences(number, paths, rename);
  console.error("");
}
process.exitCode = 1;
