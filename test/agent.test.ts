import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runAgent, type ToolEvent } from "../src/agent.ts";
import type {
  ChatClient,
  ChatMessage,
  ModelResponse,
  ToolCall,
} from "../src/openai.ts";
import { resolveWorkspace } from "../src/tools.ts";
import {
  createSession,
  type RunSummary,
  type Session,
  type SessionEvent,
  type SessionRecorder,
} from "../src/session.ts";

async function makeWorkspace(t: TestContext): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "patchwork-agent-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return resolveWorkspace(directory);
}

function makeSession(
  workspace: string,
  options: { recorder?: SessionRecorder } = {},
): Session {
  return createSession({
    workspace,
    model: "test-model",
    ...options,
  });
}

function toolCall(id: string, name: string, args: unknown): ToolCall {
  return {
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function toolResponse(...calls: ToolCall[]): ModelResponse {
  return {
    message: { role: "assistant", content: null, tool_calls: calls },
    finishReason: "tool_calls",
  };
}

function finalResponse(text: string): ModelResponse {
  return {
    message: { role: "assistant", content: text },
    finishReason: "stop",
  };
}

test("runs tool calls and feeds their results back to the model", async (t) => {
  const workspace = await makeWorkspace(t);
  await writeFile(path.join(workspace, "hello.txt"), "before\n", "utf8");

  const expectedCall = toolCall("call_1", "replace_in_file", {
    path: "hello.txt",
    old_text: "before",
    new_text: "after",
  });

  const script = [
    toolResponse(expectedCall),
    finalResponse("Updated hello.txt."),
  ];
  const requests: ChatMessage[][] = [];
  const events: ToolEvent[] = [];

  const chat: ChatClient = async (messages, tools) => {
    requests.push(structuredClone(messages));
    assert.deepEqual(
      tools.map((tool) => tool.function.name),
      ["list_files", "read_file", "write_file", "replace_in_file"],
    );
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  const answer = await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Change before to after.",
    onToolResult: (event) => events.push(event),
    onToolPermission: () => true,
  });

  assert.equal(answer, "Updated hello.txt.");
  assert.equal(await readFile(path.join(workspace, "hello.txt"), "utf8"), "after\n");
  assert.equal(requests.length, 2);

  const first = requests[0];
  assert.ok(first);
  assert.deepEqual(
    first.map((message) => message.role),
    ["system", "user"],
  );
  assert.match(first[0]?.content ?? "", /careful coding agent/);
  assert.equal(first[1]?.content, "Change before to after.");

  const second = requests[1];
  assert.ok(second);
  assert.deepEqual(
    second.map((message) => message.role),
    ["system", "user", "assistant", "tool"],
  );

  const assistant = second[2];
  if (assistant?.role !== "assistant") {
    throw new Error("expected an assistant message");
  }
  assert.equal(assistant.content, null);
  assert.deepEqual(assistant.tool_calls, [expectedCall]);

  const toolMessage = second[3];
  if (toolMessage?.role !== "tool") {
    throw new Error("expected a tool message");
  }
  assert.equal(toolMessage.tool_call_id, "call_1");
  assert.match(toolMessage.content, /Replaced 1 occurrence in hello\.txt/);

  assert.equal(events.length, 1);
  assert.equal(events[0]?.name, "replace_in_file");
  assert.equal(events[0]?.result.isError, false);
});

test("allows reads automatically and gates writes and unknown tools", async (t) => {
  const workspace = await makeWorkspace(t);
  await writeFile(path.join(workspace, "hello.txt"), "hello\n", "utf8");

  const script = [
    toolResponse(
      toolCall("call_1", "read_file", { path: "hello.txt" }),
      toolCall("call_2", "write_file", {
        path: "denied.txt",
        content: "not written",
      }),
      toolCall("call_3", "future_tool", { path: "anything" }),
    ),
    finalResponse("Stopped safely."),
  ];
  const permissionRequests: string[] = [];
  const events: ToolEvent[] = [];

  const chat: ChatClient = async () => {
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  const answer = await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Inspect and then stop.",
    onToolPermission: ({ name }) => {
      permissionRequests.push(name);
      return false;
    },
    onToolResult: (event) => events.push(event),
  });

  assert.equal(answer, "Stopped safely.");
  assert.deepEqual(permissionRequests, ["write_file", "future_tool"]);
  assert.equal(await readFile(path.join(workspace, "hello.txt"), "utf8"), "hello\n");
  await assert.rejects(readFile(path.join(workspace, "denied.txt"), "utf8"), {
    code: "ENOENT",
  });
  assert.deepEqual(
    events.map((event) => event.name),
    ["read_file", "write_file", "future_tool"],
  );
  assert.equal(events[0]?.result.isError, false);
  assert.match(events[1]?.result.output ?? "", /Permission denied/);
  assert.match(events[2]?.result.output ?? "", /Permission denied/);
});

test("records model and tool events for a successful run", async (t) => {
  const workspace = await makeWorkspace(t);
  const events: SessionEvent[] = [];
  const recorder: SessionRecorder = {
    async record(event) {
      events.push(event);
    },
  };
  const script = [
    toolResponse(toolCall("call_1", "list_files", {})),
    finalResponse("Finished."),
  ];
  const chat: ChatClient = async () => {
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  const answer = await runAgent({
    chat,
    session: makeSession(workspace, { recorder }),
    task: "Inspect files.",
  });

  assert.equal(answer, "Finished.");
  assert.deepEqual(
    events.map((event) => event.type),
    ["model.request", "model.response", "tool.result", "model.request", "model.response", "session.end"],
  );
  const toolEvent = events[2];
  assert.ok(toolEvent?.type === "tool.result");
  assert.equal(toolEvent.callId, "call_1");
  assert.equal(toolEvent.name, "list_files");
  const endEvent = events.at(-1);
  assert.ok(endEvent?.type === "session.end");
  assert.equal(endEvent.status, "success");
  assert.equal(endEvent.answer, "Finished.");
});

test("aggregates usage and tool counts for a run summary", async (t) => {
  const workspace = await makeWorkspace(t);
  let summary: RunSummary | undefined;
  const script: ModelResponse[] = [
    {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [toolCall("call_1", "list_files", {})],
      },
      finishReason: "tool_calls",
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    },
    {
      message: { role: "assistant", content: "Finished." },
      finishReason: "stop",
      usage: { promptTokens: 150, completionTokens: 10, totalTokens: 160 },
    },
  ];
  const chat: ChatClient = async () => {
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Inspect files.",
    onRunSummary: (value) => {
      summary = value;
    },
  });

  assert.ok(summary);
  assert.equal(summary.status, "success");
  assert.equal(summary.modelCalls, 2);
  assert.equal(summary.toolCalls, 1);
  assert.equal(summary.toolSuccesses, 1);
  assert.equal(summary.toolErrors, 0);
  assert.equal(summary.readOnlyToolCalls, 1);
  assert.equal(summary.mutatingToolCalls, 0);
  assert.deepEqual(summary.finishReasons, ["tool_calls", "stop"]);
  assert.equal(summary.usage.promptTokens, 250);
  assert.equal(summary.usage.completionTokens, 30);
  assert.equal(summary.usage.totalTokens, 280);
  assert.equal(summary.usage.latestPromptTokens, 150);
  assert.equal(summary.usage.peakPromptTokens, 150);
});

test("surfaces assistant text emitted alongside tool calls", async (t) => {
  const workspace = await makeWorkspace(t);
  const script: ModelResponse[] = [
    {
      message: {
        role: "assistant",
        content: "Let me list the files first.\nThen I will continue.",
        tool_calls: [toolCall("call_1", "list_files", {})],
      },
      finishReason: "tool_calls",
    },
    finalResponse("All done."),
  ];
  const chat: ChatClient = async () => {
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };
  const texts: string[] = [];

  const answer = await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Inspect files.",
    onAssistantText: (text) => texts.push(text),
  });

  assert.equal(answer, "All done.");
  assert.deepEqual(texts, ["Let me list the files first.\nThen I will continue."]);
});

test("ignores empty assistant text on tool call turns", async (t) => {
  const workspace = await makeWorkspace(t);
  const script: ModelResponse[] = [
    {
      message: {
        role: "assistant",
        content: "   ",
        tool_calls: [toolCall("call_1", "list_files", {})],
      },
      finishReason: "tool_calls",
    },
    toolResponse(toolCall("call_2", "list_files", {})),
    finalResponse("All done."),
  ];
  const chat: ChatClient = async () => {
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };
  const texts: string[] = [];

  await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Inspect files.",
    onAssistantText: (text) => texts.push(text),
  });

  assert.deepEqual(texts, []);
});

test("executes multiple tool calls in order and records each result", async (t) => {
  const workspace = await makeWorkspace(t);
  await writeFile(path.join(workspace, "a.txt"), "A", "utf8");

  const script = [
    toolResponse(
      toolCall("call_1", "read_file", { path: "a.txt" }),
      toolCall("call_2", "write_file", { path: "b.txt", content: "B" }),
    ),
    finalResponse("Done."),
  ];
  const requests: ChatMessage[][] = [];

  const chat: ChatClient = async (messages) => {
    requests.push(structuredClone(messages));
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  const answer = await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Copy A to B.",
    onToolPermission: () => true,
  });

  assert.equal(answer, "Done.");
  assert.equal(await readFile(path.join(workspace, "b.txt"), "utf8"), "B");

  const second = requests[1];
  assert.ok(second);
  assert.deepEqual(
    second.slice(2).map((message) => message.role),
    ["assistant", "tool", "tool"],
  );

  const firstTool = second[3];
  const secondTool = second[4];
  if (firstTool?.role !== "tool" || secondTool?.role !== "tool") {
    throw new Error("expected two tool messages");
  }

  assert.equal(firstTool.tool_call_id, "call_1");
  assert.equal(secondTool.tool_call_id, "call_2");
  assert.equal(firstTool.content, "A");
  assert.match(secondTool.content, /Created b\.txt/);
});

test("returns tool and argument errors to the model so it can recover", async (t) => {
  const workspace = await makeWorkspace(t);

  const badJsonCall: ToolCall = {
    id: "call_3",
    type: "function",
    function: { name: "write_file", arguments: "{not json" },
  };
  const script = [
    toolResponse(
      toolCall("call_1", "read_file", { path: "missing.txt" }),
      toolCall("call_2", "no_such_tool", {}),
      badJsonCall,
    ),
    finalResponse("Recovered."),
  ];
  const requests: ChatMessage[][] = [];
  const events: ToolEvent[] = [];

  const chat: ChatClient = async (messages) => {
    requests.push(structuredClone(messages));
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  const answer = await runAgent({
    chat,
    session: makeSession(workspace),
    task: "Try things.",
    onToolResult: (event) => events.push(event),
    onToolPermission: () => true,
  });

  assert.equal(answer, "Recovered.");

  const second = requests[1];
  assert.ok(second);
  assert.deepEqual(
    second.slice(2).map((message) => message.role),
    ["assistant", "tool", "tool", "tool"],
  );

  const toolMessages = second.slice(3);
  for (const message of toolMessages) {
    if (message.role !== "tool") {
      throw new Error("expected a tool message");
    }
    assert.match(message.content, /^Error: /);
  }

  assert.match(toolMessages[0]?.content ?? "", /path not found/i);
  assert.match(toolMessages[1]?.content ?? "", /Unknown tool/);
  assert.match(toolMessages[2]?.content ?? "", /valid JSON/);
  assert.deepEqual(
    events.map((event) => event.result.isError),
    [true, true, true],
  );
});

test("stops after the model-call limit", async (t) => {
  const workspace = await makeWorkspace(t);
  let calls = 0;

  const chat: ChatClient = async () => {
    calls += 1;
    return toolResponse(toolCall(`call_${calls}`, "list_files", {}));
  };

  await assert.rejects(
    runAgent({ chat, session: makeSession(workspace), task: "Loop forever.", maxModelCalls: 2 }),
    /within 2 model calls/,
  );
  assert.equal(calls, 2);
});

test("rejects truncated, blocked, unexpected, and empty final responses without executing tool calls", async (t) => {
  const workspace = await makeWorkspace(t);
  const blockedCall = toolCall("call_1", "write_file", {
    path: "should-not-exist.txt",
    content: "x",
  });

  const cases: Array<[ModelResponse, RegExp]> = [
    [
      {
        message: { role: "assistant", content: null, tool_calls: [blockedCall] },
        finishReason: "length",
      },
      /length limit/,
    ],
    [
      {
        message: { role: "assistant", content: "blocked" },
        finishReason: "content_filter",
      },
      /content filter/,
    ],
    [
      {
        message: { role: "assistant", content: null },
        finishReason: "tool_calls",
      },
      /Unexpected finish reason "tool_calls"/,
    ],
    [
      {
        message: { role: "assistant", content: "   " },
        finishReason: "stop",
      },
      /without a final answer/,
    ],
  ];

  for (const [response, pattern] of cases) {
    const chat: ChatClient = async () => response;
    await assert.rejects(
      runAgent({ chat, session: makeSession(workspace), task: "Test." }),
      pattern,
    );
  }

  await assert.rejects(readFile(path.join(workspace, "should-not-exist.txt"), "utf8"), {
    code: "ENOENT",
  });
});

test("carries completed exchanges into follow-up tasks on the same session", async (t) => {
  const workspace = await makeWorkspace(t);
  const session = makeSession(workspace);
  const requests: ChatMessage[][] = [];
  const script = [finalResponse("First answer."), finalResponse("Second answer.")];
  const chat: ChatClient = async (messages) => {
    requests.push(structuredClone(messages));
    const next = script.shift();
    assert.ok(next, "unexpected model call");
    return next;
  };

  assert.equal(
    await runAgent({ chat, session, task: "First task." }),
    "First answer.",
  );
  assert.equal(
    await runAgent({ chat, session, task: "Second task." }),
    "Second answer.",
  );

  const secondRequest = requests[1];
  assert.ok(secondRequest);
  assert.deepEqual(
    secondRequest.map((message) => message.role),
    ["system", "user", "assistant", "user"],
  );
  assert.equal(secondRequest[1]?.content, "First task.");
  assert.equal(secondRequest[2]?.content, "First answer.");
  assert.equal(secondRequest[3]?.content, "Second task.");

  assert.deepEqual(
    session.messages.map((message) => message.role),
    ["system", "user", "assistant", "user", "assistant"],
  );
  assert.equal(session.messages[4]?.content, "Second answer.");
});

test("leaves session history unchanged when a run fails partway through", async (t) => {
  const workspace = await makeWorkspace(t);
  const session = makeSession(workspace);
  let calls = 0;
  const chat: ChatClient = async () => {
    calls += 1;
    if (calls === 1) {
      return finalResponse("Done.");
    }
    if (calls === 2) {
      return toolResponse(toolCall("call_1", "list_files", {}));
    }
    return {
      message: { role: "assistant", content: null, tool_calls: [toolCall("call_2", "list_files", {})] },
      finishReason: "length",
    };
  };

  await runAgent({ chat, session, task: "First task." });
  const before = structuredClone(session.messages);

  await assert.rejects(
    runAgent({ chat, session, task: "Failing task." }),
    /length limit/,
  );
  assert.deepEqual(session.messages, before);
});
