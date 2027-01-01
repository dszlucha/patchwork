# Patchwork

A minimal coding agent in TypeScript, using the OpenAI Chat Completions API over the built-in `fetch`.

The goal is to make the agent loop easy to follow: send the conversation, handle tool calls, append tool results, and repeat until the model gives a final answer.

## What it is

- A small, readable example of a coding-agent loop built with TypeScript and Node.js.
- A CLI that lets a model inspect and edit text files inside a chosen workspace.
- A workspace-confined tool interface with approval prompts for file changes.
- An educational project for experimenting with prompts, tool calls, model limits, and session traces.

```mermaid
flowchart LR
    User[User task] --> CLI[CLI]
    CLI --> Agent[Agent loop]
    Agent <-->|Chat messages and tool calls| Model[OpenAI API]
    Agent --> Tools[File tools]
    Tools --> Workspace[(Workspace)]
    Workspace --> Tools
    Tools --> Agent
    Agent --> Recorder[(Optional JSONL session)]
    Agent --> CLI
    CLI --> Result[Final answer]
```

## What it is not
- A multi-turn coding agent. The agent runs one tool loop until finished or model call limit reached.
- Context management: There is no deduplication of tool result context or other context reduction management.

## Requirements

- Node.js 24 or newer (tested on Node 26; uses native TypeScript execution)
- `OPENAI_API_KEY`
- `OPENAI_MODEL`, set to a Chat Completions model that supports tool calling
- `OPENAI_BASE_URL`, optional, base URL for the OpenAI API (default: http://127.0.0.1:11434) 

## Setup

```bash
npm install
```

`npm install` only installs dev dependencies (`typescript` and `@types/node`). There are no runtime dependencies.

## Install as a command

To install Patchwork globally while keeping edits in this checkout live:

```bash
npm install
npm link
```

`npm link` creates a symlink from your global npm bin directory to this package, so
`patchwork` runs the source in this repository and source edits are immediately usable.
Verify the command with:

```bash
patchwork --help
```

Remove the editable global link with:

```bash
npm unlink -g patchwork
```

To run without a global command, use `npm start -- "<task>"` or `node src/cli.ts "<task>"`.

## Usage

```bash
export OPENAI_API_KEY="..."
export OPENAI_MODEL="..."
export OPENAI_BASE_URL="..."

patchwork --models
patchwork --model gpt-4.1-mini "Add input validation"
patchwork --workspace . "Add input validation to src/tools.ts"
patchwork --max-model-calls 40 "Refactor the authentication flow"
patchwork --no-markdown "Explain this project"
patchwork --auto-approve "Implement the requested refactor"
```

- `--workspace <dir>` limits the agent to that directory. It defaults to the current directory.
- `--session-dir <dir>` optionally writes an append-only JSONL trace for debugging and testing.
- `--model <model>` overrides `OPENAI_MODEL` for the current run.
- `--max-model-calls <count>` limits the number of model calls (default: 20). The value must be a positive integer.
- `--no-markdown` prints the final answer as plain text instead of rendering Markdown.
- `--auto-approve` allows mutating and unknown tool calls to execute without interactive y/n prompts.
- `--models` lists model IDs from `OPENAI_BASE_URL`/`/v1/models` without starting the agent.
- `--help` prints usage.
- Tool activity is printed to stderr. The final answer is printed to stdout.
- A run summary is printed to stderr after success or error, including model/tool counts,
  elapsed time, finish reasons, and provider-reported token usage when available.

## Tools

The model can use one fixed-command tool and four workspace file tools. Paths are relative to the workspace.

| Tool | Behavior |
| --- | --- |
| `bash` | Runs one exact allowlisted command: `pwd`, `ls`, `git status`, `git diff`, `git log`, `npm test`, `npm run typecheck`, or `npm run check`. No shell operators or extra arguments are accepted. |
| `list_files` | Recursively lists files, skipping `.git`, `node_modules`, and symlinks. Truncated at 500 files. |
| `read_file` | Reads a UTF-8 text file. Rejects files over 256 KB and binary files. |
| `write_file` | Creates or overwrites a file. The parent directory must already exist. |
| `replace_in_file` | Replaces exact text that occurs exactly once in a file. |

The `bash` tool runs one fixed command at a time inside the resolved workspace. It accepts only:
`pwd`, `ls`, `git status`, `git diff`, `git log`, `npm test`, `npm run typecheck`, and `npm run check`.
Commands are passed directly to the executable without a shell, so shell operators and extra arguments are rejected.

## How the loop works

1. `src/cli.ts` validates the environment, resolves the workspace, and starts the agent.
2. `src/agent.ts` sends the system prompt, user task, and tool definitions to the model.
3. If the assistant message contains `tool_calls`, each call is executed in order through `src/tools.ts`.
   Read-only calls (`bash`, `list_files`, and `read_file`) execute automatically. Mutating or unknown calls require approval through the CLI's y/n prompt; the default answer is No. `--auto-approve` replaces this prompt with approval for those calls.
4. The assistant message and one `tool` message per call are appended to the conversation, and the request is sent again.
5. When the model returns no tool calls with `finish_reason: "stop"`, its text is returned as the final answer.

```mermaid
sequenceDiagram
    actor User
    participant CLI
    participant Agent as Agent loop
    participant Model as Chat Completions API
    participant Tools as File tools
    participant Workspace

    User->>CLI: Submit task
    CLI->>Agent: Start with task and workspace
    loop Until final answer or model-call limit
        Agent->>Model: Send conversation and tool definitions
        Model-->>Agent: Assistant response
        alt Response contains tool calls
            loop For each tool call, in order
                opt Mutating or unknown tool and auto-approve is off
                    Agent->>CLI: Request permission
                    CLI->>User: Prompt for approval
                    User-->>CLI: Approve or deny
                    CLI-->>Agent: Permission decision
                end
                alt Allowed
                    Agent->>Tools: Execute tool call
                    Tools->>Workspace: Access files as needed
                    Workspace-->>Tools: File data or operation result
                    Tools-->>Agent: Tool result or error
                else Denied
                    Agent->>Agent: Create permission-denied result
                end
                Agent->>Agent: Append tool result to conversation
            end
        else Valid final answer
            Agent-->>CLI: Return answer
            CLI-->>User: Print answer and run summary
        end
    end
    Note over Agent,CLI: API errors, invalid responses, or the model-call limit end the run with an error.
```

## Run summaries

The CLI prints a compact summary to stderr after each run. It includes the run status,
model-call limit and usage, tool counts, elapsed time, finish reasons, and the number of
messages in the final conversation held by the agent.

When the provider returns Chat Completions `usage` data, Patchwork reports prompt,
completion, and total tokens, plus the latest and peak prompt-token counts across model
calls. Providers may omit usage data. Patchwork does not estimate tokens or infer a
provider's context-window limit, so unavailable context-window size and remaining context
are not claimed.

Errors in tool arguments or file operations are returned to the model as tool results so it can recover. HTTP/API errors, malformed responses, truncated responses (`length`), content-filtered responses, empty final answers, and exceeding 20 model calls end the run with an error.

## Safety and limits

- Paths are confined to the resolved workspace. Absolute paths, `..` escapes, and symlinks pointing outside the workspace are rejected.
- Symlinks inside the workspace are not followed when listing files.
- File contents are sent to OpenAI only when the model requests them with `read_file`.
- `bash`, `list_files`, and `read_file` execute without prompting. `bash` accepts only fixed allowlisted commands and executes them in the workspace without a shell. Mutating tools (`write_file` and `replace_in_file`) require a y/n approval in the CLI; the default is No.
- `--auto-approve` allows mutating and unknown tool calls without prompting. Unknown tool names are still rejected by the tool dispatcher after approval.
- Unknown tool names are denied by default without `--auto-approve`. An agent library caller can supply a custom permission callback.
- `OPENAI_API_KEY` is read from the environment and is never logged by the application.
- Only one task is handled per invocation. SSE responses are assembled before the agent loop continues; there is no incremental output, retry logic, or saved conversation history.

## Development

```bash
npm run typecheck   # tsc --noEmit
npm test            # node --test, using a fake model and fake fetch
npm run check       # typecheck and tests
```

Tests never call the OpenAI API or access the network.

## Examples
[EXAMPLES](EXAMPLES.md)
