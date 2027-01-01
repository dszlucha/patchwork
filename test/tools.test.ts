import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  executeTool,
  isReadOnlyTool,
  resolveWorkspace,
  TOOL_DEFINITIONS,
} from "../src/tools.ts";

async function makeTempDir(t: TestContext): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "patchwork-test-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

async function makeWorkspace(t: TestContext): Promise<string> {
  return resolveWorkspace(await makeTempDir(t));
}

function call(root: string, name: string, args: unknown) {
  return executeTool(name, JSON.stringify(args), root);
}

async function assertMissing(filePath: string): Promise<void> {
  await assert.rejects(readFile(filePath, "utf8"), (error: unknown) => {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  });
}

test("exposes the Bash and four file tools with closed object schemas", () => {
  assert.deepEqual(
    TOOL_DEFINITIONS.map((tool) => tool.function.name),
    ["bash", "list_files", "read_file", "write_file", "replace_in_file"],
  );

  for (const tool of TOOL_DEFINITIONS) {
    assert.equal(tool.type, "function");
    assert.equal(tool.function.parameters.type, "object");
    assert.equal(tool.function.parameters.additionalProperties, false);
  }
});

test("classifies Bash and list/read tools as read-only", () => {
  assert.equal(isReadOnlyTool("bash"), true);
  assert.equal(isReadOnlyTool("list_files"), true);
  assert.equal(isReadOnlyTool("read_file"), true);
  assert.equal(isReadOnlyTool("write_file"), false);
  assert.equal(isReadOnlyTool("replace_in_file"), false);
  assert.equal(isReadOnlyTool("future_mutating_tool"), false);
});

test("bash runs only exact allowlisted commands in the workspace", async (t) => {
  const root = await makeWorkspace(t);
  await writeFile(path.join(root, "example.txt"), "example", "utf8");

  const pwd = await call(root, "bash", { command: "pwd" });
  assert.equal(pwd.isError, false);
  assert.equal(pwd.output, root);

  const ls = await call(root, "bash", { command: "ls" });
  assert.equal(ls.isError, false);
  assert.equal(ls.output, "example.txt");
  assert.equal(ls.summary, "Ran ls in workspace");

  for (const command of [
    "rm -rf /",
    "git status; ls",
    "ls | cat",
    "echo $(pwd)",
    "git",
  ]) {
    const rejected = await call(root, "bash", { command });
    assert.equal(rejected.isError, true);
    assert.match(rejected.output, /command is not allowlisted/);
  }
});

test("resolveWorkspace rejects missing paths and files", async (t) => {
  const directory = await makeTempDir(t);

  await assert.rejects(
    resolveWorkspace(path.join(directory, "missing")),
    /Workspace does not exist/,
  );

  const file = path.join(directory, "file.txt");
  await writeFile(file, "x", "utf8");
  await assert.rejects(resolveWorkspace(file), /Workspace is not a directory/);
});

test("list_files lists workspace-relative files and skips ignored directories and symlinks", async (t) => {
  const root = await makeWorkspace(t);
  const outside = await makeTempDir(t);

  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, ".git"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });

  await writeFile(path.join(root, "src", "b.ts"), "b", "utf8");
  await writeFile(path.join(root, "src", "a.ts"), "a", "utf8");
  await writeFile(path.join(root, "README.md"), "readme", "utf8");
  await writeFile(path.join(root, ".git", "config"), "secret", "utf8");
  await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "x", "utf8");
  await writeFile(path.join(outside, "outside.txt"), "outside", "utf8");
  await symlink(path.join(outside, "outside.txt"), path.join(root, "escape.txt"));

  const all = await call(root, "list_files", {});
  assert.equal(all.isError, false);
  assert.equal(all.output, ["README.md", "src/a.ts", "src/b.ts"].join("\n"));
  assert.match(all.summary, /Listed 3 files under workspace root/);

  const nested = await call(root, "list_files", { path: "src" });
  assert.equal(nested.isError, false);
  assert.equal(nested.output, "src/a.ts\nsrc/b.ts");

  const notDirectory = await call(root, "list_files", { path: "README.md" });
  assert.equal(notDirectory.isError, true);
  assert.match(notDirectory.output, /not a directory/);
});

test("read_file reads text files, follows symlinks inside the workspace, and reports empty files", async (t) => {
  const root = await makeWorkspace(t);

  await writeFile(path.join(root, "note.txt"), "hello\nworld\n", "utf8");
  const note = await call(root, "read_file", { path: "note.txt" });
  assert.equal(note.isError, false);
  assert.equal(note.output, "hello\nworld\n");
  assert.match(note.summary, /Read note\.txt \(12 bytes\)/);

  await symlink(path.join(root, "note.txt"), path.join(root, "alias.txt"));
  const alias = await call(root, "read_file", { path: "alias.txt" });
  assert.equal(alias.isError, false);
  assert.equal(alias.output, "hello\nworld\n");

  await writeFile(path.join(root, "empty.txt"), "", "utf8");
  const empty = await call(root, "read_file", { path: "empty.txt" });
  assert.equal(empty.isError, false);
  assert.equal(empty.output, "(empty file)");
});

test("read_file rejects missing paths, directories, binary files, and oversized files", async (t) => {
  const root = await makeWorkspace(t);

  const missing = await call(root, "read_file", { path: "missing.txt" });
  assert.equal(missing.isError, true);
  assert.match(missing.output, /^Error: read_file: path not found: missing\.txt/);

  await mkdir(path.join(root, "folder"));
  const directory = await call(root, "read_file", { path: "folder" });
  assert.equal(directory.isError, true);
  assert.match(directory.output, /not a regular file/);

  await writeFile(path.join(root, "binary.bin"), Buffer.from([0, 1, 2]));
  const binary = await call(root, "read_file", { path: "binary.bin" });
  assert.equal(binary.isError, true);
  assert.match(binary.output, /binary file/);

  await writeFile(path.join(root, "large.txt"), Buffer.alloc(256 * 1024 + 1, 97));
  const large = await call(root, "read_file", { path: "large.txt" });
  assert.equal(large.isError, true);
  assert.match(large.output, /too large to read/);
});

test("write_file creates parents and overwrites files", async (t) => {
  const root = await makeWorkspace(t);
  await mkdir(path.join(root, "src"));

  const created = await call(root, "write_file", {
    path: "src/new.ts",
    content: "export const x = 1;\n",
  });
  assert.equal(created.isError, false);
  assert.match(created.summary, /^Created src\/new\.ts/);
  assert.equal(await readFile(path.join(root, "src", "new.ts"), "utf8"), "export const x = 1;\n");

  const overwritten = await call(root, "write_file", {
    path: "src/new.ts",
    content: "export const x = 2;\n",
  });
  assert.equal(overwritten.isError, false);
  assert.match(overwritten.summary, /^Overwrote src\/new\.ts/);
  assert.equal(await readFile(path.join(root, "src", "new.ts"), "utf8"), "export const x = 2;\n");

  const empty = await call(root, "write_file", { path: "empty.txt", content: "" });
  assert.equal(empty.isError, false);
  assert.equal(await readFile(path.join(root, "empty.txt"), "utf8"), "");

  const missingParent = await call(root, "write_file", {
    path: "missing/file.ts",
    content: "x",
  });
  assert.equal(missingParent.isError, false);
  assert.match(missingParent.summary, /^Created missing\/file\.ts/);
  assert.equal(await readFile(path.join(root, "missing", "file.ts"), "utf8"), "x");

  const nestedParent = await call(root, "write_file", {
    path: "deep/nested/file.ts",
    content: "nested",
  });
  assert.equal(nestedParent.isError, false);
  assert.match(nestedParent.summary, /^Created deep\/nested\/file\.ts/);
  assert.equal(await readFile(path.join(root, "deep", "nested", "file.ts"), "utf8"), "nested");

  const directoryTarget = await call(root, "write_file", { path: "src/", content: "x" });
  assert.equal(directoryTarget.isError, true);
  assert.match(directoryTarget.output, /must point to a file, not a directory/);
});

test("file tools reject paths outside the workspace and symlink escapes", async (t) => {
  const root = await makeWorkspace(t);
  const outside = await makeTempDir(t);
  const outsideFile = path.join(outside, "secret.txt");

  await writeFile(outsideFile, "secret", "utf8");
  await symlink(outsideFile, path.join(root, "escape.txt"));
  await symlink(outside, path.join(root, "linked"));
  await symlink(path.join(root, "missing-target.txt"), path.join(root, "dangling.txt"));

  const attempts = [
    () => call(root, "read_file", { path: "../secret.txt" }),
    () => call(root, "read_file", { path: outsideFile }),
    () => call(root, "read_file", { path: "escape.txt" }),
    () => call(root, "write_file", { path: "../created.txt", content: "x" }),
    () => call(root, "write_file", { path: "escape.txt", content: "changed" }),
    () => call(root, "write_file", { path: "linked/created.txt", content: "x" }),
    () => call(root, "write_file", { path: "dangling.txt", content: "x" }),
    () =>
      call(root, "replace_in_file", {
        path: "escape.txt",
        old_text: "secret",
        new_text: "changed",
      }),
    () => call(root, "list_files", { path: ".." }),
  ];

  for (const attempt of attempts) {
    const result = await attempt();
    assert.equal(result.isError, true);
    assert.match(
      result.output,
      /outside the workspace|escapes the workspace|dangling symlink|relative to the workspace/,
    );
  }

  assert.equal(await readFile(outsideFile, "utf8"), "secret");
  await assertMissing(path.join(outside, "created.txt"));
  await assertMissing(path.join(root, "missing-target.txt"));
});

test("replace_in_file replaces exactly one exact match", async (t) => {
  const root = await makeWorkspace(t);
  const file = path.join(root, "app.ts");

  await writeFile(file, "const a = 1;\nconst b = 1;\n", "utf8");
  const ambiguous = await call(root, "replace_in_file", {
    path: "app.ts",
    old_text: "1",
    new_text: "2",
  });
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.output, /matched 2 times/);
  assert.equal(await readFile(file, "utf8"), "const a = 1;\nconst b = 1;\n");

  const replaced = await call(root, "replace_in_file", {
    path: "app.ts",
    old_text: "const b = 1;",
    new_text: "const b = $&;",
  });
  assert.equal(replaced.isError, false);
  assert.equal(await readFile(file, "utf8"), "const a = 1;\nconst b = $&;\n");

  const missing = await call(root, "replace_in_file", {
    path: "app.ts",
    old_text: "not present",
    new_text: "x",
  });
  assert.equal(missing.isError, true);
  assert.match(missing.output, /old_text was not found/);

  const empty = await call(root, "replace_in_file", {
    path: "app.ts",
    old_text: "",
    new_text: "x",
  });
  assert.equal(empty.isError, true);
  assert.match(empty.output, /must not be empty/);

  const same = await call(root, "replace_in_file", {
    path: "app.ts",
    old_text: "const a = 1;",
    new_text: "const a = 1;",
  });
  assert.equal(same.isError, true);
  assert.match(same.output, /identical/);

  await writeFile(file, "aaa", "utf8");
  const overlapping = await call(root, "replace_in_file", {
    path: "app.ts",
    old_text: "aa",
    new_text: "b",
  });
  assert.equal(overlapping.isError, true);
  assert.match(overlapping.output, /matched 2 times/);
  assert.equal(await readFile(file, "utf8"), "aaa");
});

test("tool argument validation rejects malformed and unexpected input", async (t) => {
  const root = await makeWorkspace(t);

  const cases: Array<[string, string, RegExp]> = [
    ["bash", JSON.stringify({}), /"command" must be a string/],
    ["bash", JSON.stringify({ command: "pwd", extra: true }), /unexpected argument "extra"/],
    ["read_file", "{not json", /valid JSON/],
    ["read_file", "[]", /JSON object/],
    ["read_file", JSON.stringify({}), /"path" must be a string/],
    ["read_file", JSON.stringify({ path: 42 }), /"path" must be a string/],
    [
      "read_file",
      JSON.stringify({ path: "x.txt", extra: true }),
      /unexpected argument "extra"/,
    ],
    ["list_files", JSON.stringify({ path: "" }), /non-empty string/],
    ["write_file", JSON.stringify({ path: "x.txt" }), /"content" must be a string/],
    [
      "replace_in_file",
      JSON.stringify({ path: "x.txt", old_text: "a" }),
      /"new_text" must be a string/,
    ],
    ["unknown_tool", "{}", /Unknown tool "unknown_tool"/],
  ];

  for (const [name, rawArguments, pattern] of cases) {
    const result = await executeTool(name, rawArguments, root);
    assert.equal(result.isError, true, `${name} ${rawArguments}`);
    assert.match(result.output, /^Error: /);
    assert.match(result.output, pattern);
  }
});
