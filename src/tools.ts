import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import type { ToolDefinition } from "./openai.ts";

const MAX_READ_BYTES = 256 * 1024;
const MAX_LISTED_FILES = 500;
const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;
const COMMAND_TIMEOUT_MS = 30_000;
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules"]);
const ALLOWED_BASH_COMMANDS: ReadonlyMap<
  string,
  readonly [string, readonly string[]]
> = new Map([
  ["pwd", ["pwd", []]],
  ["ls", ["ls", []]],
  ["git status", ["git", ["status"]]],
  ["git diff", ["git", ["diff"]]],
  ["git log", ["git", ["log"]]],
  ["npm test", ["npm", ["test"]]],
  ["npm run typecheck", ["npm", ["run", "typecheck"]]],
  ["npm run check", ["npm", ["run", "check"]]],
]);

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "bash",
      description:
        "Run one fixed read-only or verification command inside the workspace. Only an exact allowlisted command is accepted; shell operators and extra arguments are not supported.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description:
              "One exact command: pwd, ls, git status, git diff, git log, npm test, npm run typecheck, or npm run check.",
          },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description:
        "Recursively list files under a directory in the workspace. Skips .git and node_modules and does not follow symlinks. Returns workspace-relative paths, truncated at 500 files.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "Optional workspace-relative directory to list. Defaults to the workspace root.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a UTF-8 text file from the workspace and return its raw contents. Fails for files larger than 256 KB or binary files.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Workspace-relative path to the file.",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description:
        "Create or overwrite a UTF-8 text file in the workspace. Missing parent directories are created.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Workspace-relative path to the file.",
          },
          content: {
            type: "string",
            description: "Complete new contents of the file.",
          },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "replace_in_file",
      description:
        "Replace an exact text occurrence in a workspace file. old_text must match exactly once, so include enough surrounding text to make it unique.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Workspace-relative path to the file.",
          },
          old_text: {
            type: "string",
            description: "Exact text to replace. It must occur exactly once in the file.",
          },
          new_text: {
            type: "string",
            description: "Text to put in place of old_text.",
          },
        },
        required: ["path", "old_text", "new_text"],
        additionalProperties: false,
      },
    },
  },
];

export function isReadOnlyTool(name: string): boolean {
  return name === "bash" || name === "list_files" || name === "read_file";
}

export type ToolResult = {
  output: string;
  summary: string;
  isError: boolean;
};

type ToolSuccess = {
  output: string;
  summary: string;
};

export async function resolveWorkspace(directory: string): Promise<string> {
  const absolute = path.resolve(directory);

  let info;
  try {
    info = await stat(absolute);
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      throw new Error(`Workspace does not exist: ${absolute}`);
    }
    throw error;
  }

  if (!info.isDirectory()) {
    throw new Error(`Workspace is not a directory: ${absolute}`);
  }

  return realpath(absolute);
}

export async function executeTool(
  name: string,
  rawArguments: string,
  workspaceRoot: string,
): Promise<ToolResult> {
  try {
    const args = parseArguments(rawArguments);
    const result = await runTool(name, args, workspaceRoot);
    return { ...result, isError: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { output: `Error: ${message}`, summary: message, isError: true };
  }
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  root: string,
): Promise<ToolSuccess> {
  switch (name) {
    case "bash":
      return bashTool(args, root);
    case "list_files":
      return listFilesTool(args, root);
    case "read_file":
      return readFileTool(args, root);
    case "write_file":
      return writeFileTool(args, root);
    case "replace_in_file":
      return replaceInFileTool(args, root);
    default: {
      const available = TOOL_DEFINITIONS.map((tool) => tool.function.name).join(", ");
      throw new ToolError(`Unknown tool "${name}". Available tools: ${available}.`);
    }
  }
}

async function bashTool(
  args: Record<string, unknown>,
  root: string,
): Promise<ToolSuccess> {
  assertOnlyKeys("bash", args, ["command"]);
  const command = requireString(args, "command");
  const allowed = ALLOWED_BASH_COMMANDS.get(command);
  if (allowed === undefined) {
    throw new ToolError(
      `bash: command is not allowlisted: ${command}`,
    );
  }

  const [executable, commandArgs] = allowed;
  const { stdout, stderr } = await executeAllowlistedCommand(
    executable,
    [...commandArgs],
    root,
  );

  const output = [stdout, stderr].filter((part) => part !== "").join("\n");
  const summary = `Ran ${command} in workspace`;
  return {
    output: output === "" ? "(no output)" : output,
    summary,
  };
}

async function executeAllowlistedCommand(
  executable: string,
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        cwd,
        encoding: "utf8",
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: MAX_COMMAND_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          if ("killed" in error && error.killed) {
            reject(new ToolError(
              `bash: command timed out after ${COMMAND_TIMEOUT_MS} milliseconds.`,
            ));
            return;
          }
          const detail = stderr.trim();
          reject(new ToolError(
            detail === ""
              ? `bash: command failed (${error.message}).`
              : `bash: command failed: ${detail}`,
          ));
          return;
        }

        const combinedBytes = Buffer.byteLength(stdout + stderr, "utf8");
        if (combinedBytes > MAX_COMMAND_OUTPUT_BYTES) {
          reject(new ToolError(
            `bash: output exceeded ${MAX_COMMAND_OUTPUT_BYTES} bytes.`,
          ));
          return;
        }

        resolve({ stdout: stdout.trimEnd(), stderr: stderr.trimEnd() });
      },
    );
  });
}

async function listFilesTool(
  args: Record<string, unknown>,
  root: string,
): Promise<ToolSuccess> {
  assertOnlyKeys("list_files", args, ["path"]);

  let inputPath = ".";
  if (Object.hasOwn(args, "path")) {
    inputPath = requireRelativePath("list_files", args.path);
  }

  const lexical = resolveLexicalPath(root, "list_files", inputPath);
  const real =
    lexical === root ? root : await resolveExisting(root, lexical, inputPath, "list_files");
  const info = await stat(real);

  if (!info.isDirectory()) {
    throw new ToolError(`list_files: not a directory: ${inputPath}`);
  }

  const files: string[] = [];
  let truncated = false;

  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (files.length >= MAX_LISTED_FILES) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }

      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) {
          continue;
        }
        await walk(absolute);
        if (truncated) {
          return;
        }
      } else if (entry.isFile()) {
        files.push(toWorkspacePath(root, absolute));
      }
    }
  };

  await walk(real);
  files.sort();

  const scope = real === root ? "workspace root" : toWorkspacePath(root, real);
  if (files.length === 0) {
    return {
      output: `(no files under ${scope})`,
      summary: `Listed 0 files under ${scope}`,
    };
  }

  let output = files.join("\n");
  if (truncated) {
    output += `\n[truncated at ${MAX_LISTED_FILES} files]`;
  }

  const count = `${files.length} file${files.length === 1 ? "" : "s"}`;
  return {
    output,
    summary: `Listed ${count}${truncated ? " (truncated)" : ""} under ${scope}`,
  };
}

async function readFileTool(
  args: Record<string, unknown>,
  root: string,
): Promise<ToolSuccess> {
  assertOnlyKeys("read_file", args, ["path"]);
  const inputPath = requireRelativePath("read_file", requireString(args, "path"));
  const file = await resolveFile(root, inputPath, "read_file");
  const text = await readTextFile(file.absolute, file.relative, "read_file");
  const bytes = Buffer.byteLength(text, "utf8");

  return {
    output: text === "" ? "(empty file)" : text,
    summary: `Read ${file.relative} (${bytes} bytes)`,
  };
}

async function writeFileTool(
  args: Record<string, unknown>,
  root: string,
): Promise<ToolSuccess> {
  assertOnlyKeys("write_file", args, ["path", "content"]);
  const inputPath = requireRelativePath("write_file", requireString(args, "path"));
  const content = requireString(args, "content");
  const target = await resolveWriteTarget(root, inputPath, "write_file");

  await writeFile(target.absolute, content, "utf8");

  const bytes = Buffer.byteLength(content, "utf8");
  const action = target.existed ? "Overwrote" : "Created";
  const message = `${action} ${target.relative} (${bytes} bytes)`;
  return { output: `${message}.`, summary: message };
}

async function replaceInFileTool(
  args: Record<string, unknown>,
  root: string,
): Promise<ToolSuccess> {
  assertOnlyKeys("replace_in_file", args, ["path", "old_text", "new_text"]);
  const inputPath = requireRelativePath(
    "replace_in_file",
    requireString(args, "path"),
  );
  const oldText = requireString(args, "old_text");
  const newText = requireString(args, "new_text");

  if (oldText === "") {
    throw new ToolError('replace_in_file: "old_text" must not be empty.');
  }
  if (oldText === newText) {
    throw new ToolError(
      'replace_in_file: "old_text" and "new_text" are identical; nothing to replace.',
    );
  }

  const file = await resolveFile(root, inputPath, "replace_in_file");
  const text = await readTextFile(file.absolute, file.relative, "replace_in_file");
  const occurrences = countOccurrences(text, oldText);

  if (occurrences === 0) {
    throw new ToolError(`replace_in_file: old_text was not found in ${file.relative}.`);
  }
  if (occurrences > 1) {
    throw new ToolError(
      `replace_in_file: old_text matched ${occurrences} times in ${file.relative}; include more context so it matches exactly once.`,
    );
  }

  const updated = text.replace(oldText, () => newText);
  await writeFile(file.absolute, updated, "utf8");

  const message = `Replaced 1 occurrence in ${file.relative}`;
  return { output: `${message}.`, summary: message };
}

function parseArguments(rawArguments: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArguments) as unknown;
  } catch {
    throw new ToolError("Tool arguments must be valid JSON.");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ToolError("Tool arguments must be a JSON object.");
  }

  return parsed as Record<string, unknown>;
}

function assertOnlyKeys(
  tool: string,
  args: Record<string, unknown>,
  allowed: string[],
): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new ToolError(`${tool}: unexpected argument "${key}".`);
    }
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string") {
    throw new ToolError(`"${key}" must be a string.`);
  }
  return value;
}

function requireRelativePath(tool: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ToolError(`${tool}: "path" must be a non-empty string.`);
  }
  if (value.includes("\0")) {
    throw new ToolError(`${tool}: "path" must not contain null bytes.`);
  }
  if (path.isAbsolute(value)) {
    throw new ToolError(`${tool}: "path" must be relative to the workspace.`);
  }
  return value;
}

function resolveLexicalPath(root: string, tool: string, inputPath: string): string {
  const absolute = path.resolve(root, inputPath);
  if (!isInside(root, absolute)) {
    throw new ToolError(`${tool}: path is outside the workspace: ${inputPath}`);
  }
  return absolute;
}

async function resolveExisting(
  root: string,
  lexical: string,
  inputPath: string,
  tool: string,
): Promise<string> {
  let real: string;
  try {
    real = await realpath(lexical);
  } catch (error) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      throw new ToolError(`${tool}: path not found: ${inputPath}`);
    }
    throw error;
  }

  if (!isInside(root, real)) {
    throw new ToolError(`${tool}: path escapes the workspace through a symlink: ${inputPath}`);
  }

  return real;
}

async function resolveFile(
  root: string,
  inputPath: string,
  tool: string,
): Promise<{ absolute: string; relative: string }> {
  const lexical = resolveLexicalPath(root, tool, inputPath);
  const real = await resolveExisting(root, lexical, inputPath, tool);
  const info = await stat(real);

  if (!info.isFile()) {
    throw new ToolError(`${tool}: not a regular file: ${inputPath}`);
  }

  return { absolute: real, relative: toWorkspacePath(root, real) };
}

async function resolveWriteTarget(
  root: string,
  inputPath: string,
  tool: string,
): Promise<{ absolute: string; relative: string; existed: boolean }> {
  const lexical = resolveLexicalPath(root, tool, inputPath);
  if (lexical === root) {
    throw new ToolError(`${tool}: path must point to a file inside the workspace.`);
  }
  if (inputPath.endsWith("/")) {
    throw new ToolError(`${tool}: path must point to a file, not a directory: ${inputPath}`);
  }

  const parent = path.dirname(lexical);
  let realParent: string | undefined;
  try {
    realParent = await realpath(parent);
  } catch (error) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      let existingAncestor = parent;
      while (existingAncestor !== root) {
        try {
          realParent = await realpath(existingAncestor);
          break;
        } catch (ancestorError) {
          if (!isErrno(ancestorError, "ENOENT") && !isErrno(ancestorError, "ENOTDIR")) {
            throw ancestorError;
          }
          existingAncestor = path.dirname(existingAncestor);
        }
      }

      if (!realParent) {
        realParent = await realpath(root);
      }

      if (!isInside(root, realParent)) {
        throw new ToolError(`${tool}: path escapes the workspace through a symlink: ${inputPath}`);
      }

      const ancestorInfo = await stat(realParent);
      if (!ancestorInfo.isDirectory()) {
        throw new ToolError(`${tool}: parent path is not a directory: ${inputPath}`);
      }

      await mkdir(parent, { recursive: true });

      try {
        realParent = await realpath(parent);
      } catch (createError) {
        throw createError;
      }
    } else {
      throw error;
    }
  }

  if (!realParent) {
    throw new ToolError(`${tool}: could not resolve parent directory: ${inputPath}`);
  }

  if (!isInside(root, realParent)) {
    throw new ToolError(`${tool}: path escapes the workspace through a symlink: ${inputPath}`);
  }

  const parentInfo = await stat(realParent);
  if (!parentInfo.isDirectory()) {
    throw new ToolError(`${tool}: parent path is not a directory: ${inputPath}`);
  }

  let target = path.join(realParent, path.basename(lexical));
  let targetInfo;
  try {
    targetInfo = await lstat(target);
  } catch (error) {
    if (!isErrno(error, "ENOENT")) {
      throw error;
    }
  }

  let existed = false;
  if (targetInfo !== undefined) {
    if (targetInfo.isSymbolicLink()) {
      try {
        target = await realpath(target);
      } catch (error) {
        if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
          throw new ToolError(`${tool}: cannot write through a dangling symlink: ${inputPath}`);
        }
        throw error;
      }
      if (!isInside(root, target)) {
        throw new ToolError(`${tool}: path escapes the workspace through a symlink: ${inputPath}`);
      }
    }

    const info = await stat(target);
    if (!info.isFile()) {
      throw new ToolError(`${tool}: path is not a regular file: ${inputPath}`);
    }
    existed = true;
  }

  return { absolute: target, relative: toWorkspacePath(root, target), existed };
}

async function readTextFile(
  absolute: string,
  relative: string,
  tool: string,
): Promise<string> {
  const info = await stat(absolute);
  if (info.size > MAX_READ_BYTES) {
    throw new ToolError(
      `${tool}: ${relative} is too large to read (${info.size} bytes; limit ${MAX_READ_BYTES} bytes).`,
    );
  }

  const bytes = await readFile(absolute);
  if (bytes.includes(0)) {
    throw new ToolError(`${tool}: ${relative} appears to be a binary file.`);
  }

  return bytes.toString("utf8");
}

function countOccurrences(text: string, search: string): number {
  let count = 0;
  let index = 0;

  while (true) {
    const found = text.indexOf(search, index);
    if (found === -1) {
      return count;
    }
    count += 1;
    // Advance by one so overlapping matches are also detected and rejected.
    index = found + 1;
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

function toWorkspacePath(root: string, absolute: string): string {
  const relative = path.relative(root, absolute);
  return relative === "" ? "." : relative.split(path.sep).join("/");
}

function isErrno(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

class ToolError extends Error {}
