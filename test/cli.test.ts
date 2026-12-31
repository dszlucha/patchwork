import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseArguments, resolveModel } from "../src/cli-arguments.ts";

test("package exposes the patchwork executable", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );

  assert.equal(packageJson.bin.patchwork, "src/cli.ts");
});

test("parses --model followed by a model name", () => {
  assert.deepEqual(parseArguments(["--model", "gpt-4.1-mini", "Fix", "the", "bug"]), {
    model: "gpt-4.1-mini",
    task: "Fix the bug",
  });
});

test("parses --model=<model>", () => {
  assert.equal(parseArguments(["--model=gpt-4.1-mini", "Fix the bug"]).model, "gpt-4.1-mini");
});

test("rejects an empty --model value", () => {
  assert.throws(
    () => parseArguments(["--model=", "Fix the bug"]),
    /--model requires a model name/,
  );
  assert.throws(
    () => parseArguments(["--model", "", "Fix the bug"]),
    /--model requires a model name/,
  );
});

test("parses --max-model-calls followed by a positive integer", () => {
  assert.deepEqual(
    parseArguments(["--max-model-calls", "35", "Fix", "the", "bug"]),
    {
      maxModelCalls: 35,
      task: "Fix the bug",
    },
  );
});

test("parses --max-model-calls=<count>", () => {
  assert.equal(
    parseArguments(["--max-model-calls=12", "Fix the bug"]).maxModelCalls,
    12,
  );
});

test("parses --auto-approve without adding it to the task", () => {
  assert.deepEqual(parseArguments(["--auto-approve", "Fix", "the", "bug"]), {
    autoApprove: true,
    task: "Fix the bug",
  });
});

test("omits autoApprove when --auto-approve is absent", () => {
  assert.deepEqual(parseArguments(["Fix", "the", "bug"]), {
    task: "Fix the bug",
  });
});

test("parses --no-markdown without adding it to the task", () => {
  assert.deepEqual(parseArguments(["--no-markdown", "Fix", "the", "bug"]), {
    noMarkdown: true,
    task: "Fix the bug",
  });
});

test("omits noMarkdown when --no-markdown is absent", () => {
  assert.deepEqual(parseArguments(["Fix", "the", "bug"]), {
    task: "Fix the bug",
  });
});

test("rejects missing or invalid --max-model-calls values", () => {
  assert.throws(
    () => parseArguments(["--max-model-calls=", "Fix the bug"]),
    /--max-model-calls requires a positive integer/,
  );
  assert.throws(
    () => parseArguments(["--max-model-calls"]),
    /--max-model-calls requires a positive integer/,
  );
  assert.throws(
    () => parseArguments(["--max-model-calls", "0", "Fix the bug"]),
    /--max-model-calls requires a positive integer/,
  );
  assert.throws(
    () => parseArguments(["--max-model-calls", "-1", "Fix the bug"]),
    /--max-model-calls requires a positive integer/,
  );
  assert.throws(
    () => parseArguments(["--max-model-calls", "1.5", "Fix the bug"]),
    /--max-model-calls requires a positive integer/,
  );
});

test("CLI model override takes precedence over OPENAI_MODEL", () => {
  assert.equal(resolveModel("cli-model", "env-model"), "cli-model");
});

test("falls back to OPENAI_MODEL", () => {
  assert.equal(resolveModel(undefined, " env-model "), "env-model");
});

test("requires a model after applying precedence", () => {
  assert.throws(
    () => resolveModel(undefined, "  "),
    /OPENAI_MODEL is not set/,
  );
});
