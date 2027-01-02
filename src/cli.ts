#!/usr/bin/env node

import { runAgent, type ToolEvent } from "./agent.ts";
import { createOpenAIClient, listOpenAIModels, resolveOpenAIBaseUrl } from "./openai.ts";
import { resolveWorkspace } from "./tools.ts";
import {
  createJsonlSessionRecorder,
  createSession,
  type SessionRecorder,
} from "./session.ts";
import type { RunSummary } from "./session.ts";
import { parseArguments, resolveModel } from "./cli-arguments.ts";
import { createInterface } from "node:readline/promises";
import { stdin, stderr } from "node:process";
import { renderMarkdown } from "./renderer.ts";

const USAGE = `Usage: patchwork [--workspace <dir>] [--session-dir <dir>] [--max-model-calls <count>] [--auto-approve] [--no-markdown] <task>

Run a single coding task with a minimal file-editing agent.
Read-only tools run automatically; writes require confirmation.

Options:
  --workspace <dir>         Workspace the agent may read and edit (default: current directory)
  --session-dir <dir>       Save an append-only JSONL debugging trace
  --model <model>           Override OPENAI_MODEL for this run
  --max-model-calls <count> Maximum model calls before stopping (default: 20)
  --auto-approve            Allow mutating and unknown tool calls without prompts
  --no-markdown             Print the final answer as plain text instead of rendering Markdown
  --models                  List model IDs available from OPENAI_BASE_URL
  --help                    Show this help

Environment:
  OPENAI_MODEL              Model name, for example gpt-4.1-mini (overridden by --model).
  OPENAI_BASE_URL           Optional. Base URL for the OpenAI API (default: http://127.0.0.1:11434).
  OPENAI_API_KEY            Optional. Sent only to OPENAI_BASE_URL.`;

function preview(text: string, maxLength = 160): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, maxLength)}…`
    : singleLine;
}

function logToolEvent(event: ToolEvent): void {
  console.error(`[tool] ${event.name} ${preview(event.arguments)}`);
  console.error(
    `       ${event.result.isError ? "error" : "ok"}: ${preview(event.result.summary, 300)}`,
  );
}

function logAssistantText(text: string): void {
  console.error(`[assistant] ${text.replace(/\n/g, "\n            ")}`);
}

let lastRunSummary: RunSummary | undefined;

function formatElapsed(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${milliseconds}ms`;
  }
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

function printRunSummary(summary: RunSummary): void {
  console.error(
    `Summary: ${summary.status}; ${summary.modelCalls}/${summary.maxModelCalls} model calls; ` +
      `${summary.toolCalls} tool calls (${summary.toolSuccesses} ok, ${summary.toolErrors} errors); ` +
      `${formatElapsed(summary.elapsedMs)}`,
  );
  const usage = summary.usage;
  if (
    usage.promptTokens !== undefined ||
    usage.completionTokens !== undefined ||
    usage.totalTokens !== undefined
  ) {
    const fields: string[] = [];
    if (usage.promptTokens !== undefined) {
      fields.push(`prompt ${usage.promptTokens}`);
    }
    if (usage.completionTokens !== undefined) {
      fields.push(`completion ${usage.completionTokens}`);
    }
    if (usage.totalTokens !== undefined) {
      fields.push(`total ${usage.totalTokens}`);
    }
    if (usage.latestPromptTokens !== undefined) {
      fields.push(`latest prompt ${usage.latestPromptTokens}`);
    }
    if (usage.peakPromptTokens !== undefined) {
      fields.push(`peak prompt ${usage.peakPromptTokens}`);
    }
    console.error(`         usage: ${fields.join("; ")} tokens`);
  } else {
    console.error(
      `         usage: unavailable (provider did not report tokens); messages: ${summary.conversationMessages}`,
    );
  }
  console.error(
    `         tools: ${summary.readOnlyToolCalls} read-only, ${summary.mutatingToolCalls} mutating; ` +
      `finish reasons: ${summary.finishReasons.join(", ") || "none"}`,
  );
}

async function promptForToolPermission(
  name: string,
  rawArguments: string,
): Promise<boolean> {
  const rl = createInterface({ input: stdin, output: stderr });
  try {
    const answer = await rl.question(
      `[permission] Allow ${name} ${preview(rawArguments)}? [y/N] `,
    );
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv.includes("--help") || argv.includes("-h") || argv.length === 0) {
    console.log(USAGE);
    return;
  }

  if (argv.includes("--models")) {
    const apiKey = process.env.OPENAI_API_KEY?.trim() || "";
    const models = await listOpenAIModels({ apiKey });
    console.log(models.join("\n"));
    return;
  }

  const {
    workspaceDir,
    sessionDir,
    model: modelOverride,
    maxModelCalls,
    autoApprove,
    noMarkdown,
    task,
  } = parseArguments(argv);
  const workspace = await resolveWorkspace(workspaceDir ?? process.cwd());

  const apiKey = process.env.OPENAI_API_KEY?.trim() || "";

  const model = resolveModel(modelOverride, process.env.OPENAI_MODEL);
  const effectiveMaxModelCalls = maxModelCalls ?? 20;

  let recorder: SessionRecorder | undefined;

  if (sessionDir !== undefined) {
    const trace = await createJsonlSessionRecorder({
      sessionDir,
      metadata: {
        workspace,
        task,
        model,
        maxModelCalls: effectiveMaxModelCalls,
        autoApprove: autoApprove === true,
      },
    });
    recorder = trace.recorder;
    console.error(`Session: ${trace.filePath}`);
  }

  const session = createSession({
    workspace,
    model,
    ...(recorder === undefined ? {} : { recorder }),
  });
  const chat = createOpenAIClient({ apiKey, model: session.model });

  console.error(`Workspace: ${workspace}`);
  console.error(`Provider: ${resolveOpenAIBaseUrl()}`)
  console.error(`Model: ${model}`);

  console.error(renderMarkdown('---'));

  const answer = await runAgent({
    chat,
    session,
    task,
    maxModelCalls: effectiveMaxModelCalls,
    onToolResult: logToolEvent,
    onAssistantText: logAssistantText,
    onRunSummary: (summary) => {
      lastRunSummary = summary;
    },
    onToolPermission: autoApprove
      ? async () => true
      : async ({ name, arguments: rawArguments }) =>
          promptForToolPermission(name, rawArguments),
  });

  console.error(renderMarkdown('---'));

  console.log(noMarkdown ? answer : renderMarkdown(answer));
  if (lastRunSummary !== undefined) {
    console.error(renderMarkdown('---'));
    printRunSummary(lastRunSummary);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (lastRunSummary !== undefined) {
    printRunSummary(lastRunSummary);
  }
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
