import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArguments, resolveModel } from "../src/cli-arguments.ts";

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
