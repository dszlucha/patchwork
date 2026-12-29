import { runAgent, type ToolEvent } from "./agent.ts";
import { createOpenAIClient } from "./openai.ts";
import { resolveWorkspace } from "./tools.ts";
import { createJsonlSessionRecorder, type SessionRecorder } from "./session.ts";
import { marked } from 'marked';
import { markedTerminal } from 'marked-terminal';

marked.use(markedTerminal());

const USAGE = `Usage: node src/cli.ts [--workspace <dir>] [--session-dir <dir>] <task>

Run a single coding task with a minimal file-editing agent.

Options:
  --workspace <dir>  Workspace the agent may read and edit (default: current directory)
  --session-dir <dir> Save an append-only JSONL debugging trace
  --help             Show this help

Environment:
  OPENAI_MODEL       Required. Model name, for example gpt-4.1-mini.
  OPENAI_BASE_URL    Optional. Base URL for the OpenAI API (default: http://127.0.0.1:11434).
  OPENAI_API_KEY     Optional. Sent only to OPENAI_BASE_URL.`;

function parseArguments(argv: string[]): {
  workspaceDir?: string;
  sessionDir?: string;
  task: string;
} {
  let workspaceDir: string | undefined;
  let sessionDir: string | undefined;
  const taskParts: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) {
      continue;
    }

    if (argument === "--workspace") {
      const value = argv[index + 1];
      if (value === undefined || value === "") {
        throw new Error("--workspace requires a directory. Run with --help for usage.");
      }
      workspaceDir = value;
      index += 1;
    } else if (argument.startsWith("--workspace=")) {
      const value = argument.slice("--workspace=".length);
      if (value === "") {
        throw new Error("--workspace requires a directory. Run with --help for usage.");
      }
      workspaceDir = value;
    } else if (argument === "--session-dir") {
      const value = argv[index + 1];
      if (value === undefined || value === "") {
        throw new Error("--session-dir requires a directory. Run with --help for usage.");
      }
      sessionDir = value;
      index += 1;
    } else if (argument.startsWith("--session-dir=")) {
      const value = argument.slice("--session-dir=".length);
      if (value === "") {
        throw new Error("--session-dir requires a directory. Run with --help for usage.");
      }
      sessionDir = value;
    } else {
      taskParts.push(argument);
    }
  }

  const task = taskParts.join(" ").trim();
  if (task === "") {
    throw new Error("Missing task. Run with --help for usage.");
  }

  return {
    ...(workspaceDir === undefined ? {} : { workspaceDir }),
    ...(sessionDir === undefined ? {} : { sessionDir }),
    task,
  };
}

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

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }

  const { workspaceDir, sessionDir, task } = parseArguments(argv);
  const workspace = await resolveWorkspace(workspaceDir ?? process.cwd());

  const apiKey = process.env.OPENAI_API_KEY?.trim() || "";

  const model = process.env.OPENAI_MODEL?.trim();
  if (model === undefined || model === "") {
    throw new Error("OPENAI_MODEL is not set.");
  }

  const chat = createOpenAIClient({ apiKey, model });
  let recorder: SessionRecorder | undefined;

  if (sessionDir !== undefined) {
    const session = await createJsonlSessionRecorder({
      sessionDir,
      metadata: {
        workspace,
        task,
        model,
        maxModelCalls: 20,
      },
    });
    recorder = session.recorder;
    console.error(`Session: ${session.filePath}`);
  }

  console.error(`Workspace: ${workspace}`);
  console.error(`Model: ${model}`);

  const answer = await runAgent({
    chat,
    workspace,
    task,
    onToolResult: logToolEvent,
    recorder,
  });

  console.log(marked.parse(`\n${answer}`));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
