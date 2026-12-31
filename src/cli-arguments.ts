export interface CliArguments {
  workspaceDir?: string;
  sessionDir?: string;
  model?: string;
  maxModelCalls?: number;
  autoApprove?: boolean;
  noMarkdown?: boolean;
  task: string;
}

function parseMaxModelCalls(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error("--max-model-calls requires a positive integer. Run with --help for usage.");
  }

  const maxModelCalls = Number(value);
  if (!Number.isSafeInteger(maxModelCalls) || maxModelCalls <= 0) {
    throw new Error("--max-model-calls requires a positive integer. Run with --help for usage.");
  }
  return maxModelCalls;
}

export function parseArguments(argv: string[]): CliArguments {
  let workspaceDir: string | undefined;
  let sessionDir: string | undefined;
  let model: string | undefined;
  let maxModelCalls: number | undefined;
  let autoApprove = false;
  let noMarkdown = false;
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
    } else if (argument === "--model") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "") {
        throw new Error("--model requires a model name. Run with --help for usage.");
      }
      model = value.trim();
      index += 1;
    } else if (argument.startsWith("--model=")) {
      const value = argument.slice("--model=".length).trim();
      if (value === "") {
        throw new Error("--model requires a model name. Run with --help for usage.");
      }
      model = value;
    } else if (argument === "--max-model-calls") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "") {
        throw new Error("--max-model-calls requires a positive integer. Run with --help for usage.");
      }
      maxModelCalls = parseMaxModelCalls(value.trim());
      index += 1;
    } else if (argument.startsWith("--max-model-calls=")) {
      const value = argument.slice("--max-model-calls=".length).trim();
      if (value === "") {
        throw new Error("--max-model-calls requires a positive integer. Run with --help for usage.");
      }
      maxModelCalls = parseMaxModelCalls(value);
    } else if (argument === "--auto-approve") {
      autoApprove = true;
    } else if (argument === "--no-markdown") {
      noMarkdown = true;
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
    ...(model === undefined ? {} : { model }),
    ...(maxModelCalls === undefined ? {} : { maxModelCalls }),
    ...(autoApprove ? { autoApprove: true } : {}),
    ...(noMarkdown ? { noMarkdown: true } : {}),
    task,
  };
}

export function resolveModel(modelOverride: string | undefined, environmentModel: string | undefined): string {
  const model = modelOverride?.trim() || environmentModel?.trim();
  if (!model) {
    throw new Error("OPENAI_MODEL is not set.");
  }
  return model;
}
