import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  createJsonlSessionRecorder,
  createSession,
  SYSTEM_PROMPT,
} from "../src/session.ts";

async function makeDirectory(t: TestContext): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "patchwork-session-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test("writes session events as append-only JSONL", async (t) => {
  const sessionDir = await makeDirectory(t);
  const { recorder, filePath } = await createJsonlSessionRecorder({
    sessionDir,
    sessionId: "test-session",
    metadata: {
      workspace: "/tmp/workspace",
      task: "Test task",
      model: "test-model",
      maxModelCalls: 20,
      autoApprove: true,
    },
  });

  await recorder.record({
    type: "session.end",
    timestamp: "2026-12-29T17:39:33.204Z",
    schemaVersion: 1,
    status: "success",
    answer: "Done.",
    summary: {
      status: "success",
      startedAt: "2026-12-29T17:39:30.000Z",
      endedAt: "2026-12-29T17:39:33.204Z",
      elapsedMs: 3204,
      modelCalls: 2,
      maxModelCalls: 20,
      toolCalls: 1,
      toolSuccesses: 1,
      toolErrors: 0,
      readOnlyToolCalls: 1,
      mutatingToolCalls: 0,
      finishReasons: ["tool_calls", "stop"],
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      conversationMessages: 4,
    },
  });

  assert.equal(path.basename(filePath).includes("test-session"), true);
  const lines = (await readFile(filePath, "utf8")).trim().split("\n");
  assert.equal(lines.length, 2);

  const start = JSON.parse(lines[0] ?? "{}");
  assert.equal(start.type, "session.start");
  assert.equal(start.schemaVersion, 1);
  assert.equal(start.sessionId, "test-session");
  assert.equal(start.task, "Test task");
  assert.equal(start.autoApprove, true);

  const end = JSON.parse(lines[1] ?? "{}");
  assert.equal(end.type, "session.end");
  assert.equal(end.status, "success");
  assert.equal(end.answer, "Done.");
  assert.equal(end.summary.modelCalls, 2);
  assert.equal(end.summary.usage.totalTokens, 120);
});

test("creates a session with config and a seeded system prompt", () => {
  const recorder = { async record() {} };
  const session = createSession({
    workspace: "/tmp/workspace",
    model: "test-model",
    recorder,
  });

  assert.equal(session.workspace, "/tmp/workspace");
  assert.equal(session.model, "test-model");
  assert.equal(session.recorder, recorder);
  assert.deepEqual(
    session.messages.map((message) => message.role),
    ["system"],
  );
  assert.equal(session.messages[0]?.content, SYSTEM_PROMPT);
});
