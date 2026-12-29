export type ToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type AssistantMessage = {
  role: "assistant";
  content: string | null;
  tool_calls?: ToolCall[];
};

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | AssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

export type ModelResponse = {
  message: AssistantMessage;
  finishReason: string;
};

export type ChatClient = (
  messages: ChatMessage[],
  tools: ToolDefinition[],
) => Promise<ModelResponse>;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const CHAT_COMPLETIONS_URL = "http://127.0.0.1:11434/v1/chat/completions";

export function createOpenAIClient(options: {
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
}): ChatClient {
  const { apiKey, model, fetchImpl = fetch } = options;

  return async (messages, tools) => {
    const response = await fetchImpl(CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ model, messages, tools }),
    });

    const body = await response.text();

    if (!response.ok) {
      const data = parseErrorBody(body);
      const detail = apiErrorMessage(data) ?? (body.trim() || response.statusText);
      const suffix = detail === "" ? "" : `: ${truncate(detail, 500)}`;
      throw new Error(`OpenAI API request failed (${response.status})${suffix}`);
    }

    return parseChatCompletion(parseSuccessBody(body));
  };
}

function parseSuccessBody(body: string): unknown {
  if (body.trim() === "") {
    throw new Error("OpenAI API returned an empty response body.");
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error("OpenAI API returned invalid JSON.");
  }
}

function parseErrorBody(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function parseChatCompletion(data: unknown): ModelResponse {
  if (!isRecord(data) || !Array.isArray(data.choices) || data.choices.length === 0) {
    throw new Error("OpenAI API response has no choices.");
  }

  const choices: unknown[] = data.choices;
  const choice = choices[0];

  if (
    !isRecord(choice) ||
    typeof choice.finish_reason !== "string" ||
    choice.finish_reason === "" ||
    !isRecord(choice.message)
  ) {
    throw new Error("OpenAI API response has an invalid choice.");
  }

  const rawMessage = choice.message;

  if (rawMessage.role !== "assistant") {
    throw new Error("OpenAI API response has an invalid assistant message.");
  }

  const content = rawMessage.content ?? null;
  if (content !== null && typeof content !== "string") {
    throw new Error("OpenAI API response has an invalid assistant message.");
  }

  let toolCalls: ToolCall[] = [];
  if (rawMessage.tool_calls !== undefined) {
    if (!Array.isArray(rawMessage.tool_calls)) {
      throw new Error("OpenAI API response has invalid tool_calls.");
    }
    toolCalls = rawMessage.tool_calls.map(parseToolCall);
  }

  const message: AssistantMessage = { role: "assistant", content };
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls;
  }

  return { message, finishReason: choice.finish_reason };
}

function parseToolCall(raw: unknown, index: number): ToolCall {
  if (
    !isRecord(raw) ||
    typeof raw.id !== "string" ||
    raw.id === "" ||
    raw.type !== "function" ||
    !isRecord(raw.function) ||
    typeof raw.function.name !== "string" ||
    raw.function.name === "" ||
    typeof raw.function.arguments !== "string"
  ) {
    throw new Error(`OpenAI API response has an invalid tool call at index ${index}.`);
  }

  return {
    id: raw.id,
    type: "function",
    function: {
      name: raw.function.name,
      arguments: raw.function.arguments,
    },
  };
}

function apiErrorMessage(data: unknown): string | undefined {
  if (
    !isRecord(data) ||
    !isRecord(data.error) ||
    typeof data.error.message !== "string"
  ) {
    return undefined;
  }

  return data.error.message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, maxLength)}…`
    : singleLine;
}
