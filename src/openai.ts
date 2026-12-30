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
  usage?: ModelUsage;
};

export type ModelUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

export type ChatClient = (
  messages: ChatMessage[],
  tools: ToolDefinition[],
) => Promise<ModelResponse>;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export function resolveOpenAIBaseUrl(): string {
  const baseUrl = process.env.OPENAI_BASE_URL?.trim();
  return (baseUrl || "http://127.0.0.1:11434").replace(/\/+$/, "");
}

function resolveAttributionHeaders(baseUrl: string): Record<string, string> {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    if (hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai")) {
      return {
        "HTTP-Referer": "https://github.com/dszlucha/patchwork",
        "X-Title": "Patchwork",
      };
    }
  } catch {
    // Invalid URLs are handled by fetch; attribution must not change that behavior.
  }
  return {};
}

export async function listOpenAIModels(options: {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): Promise<string[]> {
  const baseUrl = (options.baseUrl ?? resolveOpenAIBaseUrl()).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${baseUrl}/v1/models`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
      ...resolveAttributionHeaders(baseUrl),
    },
  });

  const body = await response.text();
  if (!response.ok) {
    const data = parseErrorBody(body);
    const detail = apiErrorMessage(data) ?? (body.trim() || response.statusText);
    const suffix = detail === "" ? "" : `: ${truncate(detail, 500)}`;
    throw new Error(`OpenAI API request failed (${response.status})${suffix}`);
  }

  let data: unknown;
  try {
    data = parseSuccessBody(body, response.headers.get("content-type"));
  } catch (error) {
    throw error;
  }

  if (!isRecord(data) || !Array.isArray(data.data)) {
    throw new Error("OpenAI API models response has invalid data.");
  }

  return data.data.flatMap((model: unknown) => {
    if (!isRecord(model) || typeof model.id !== "string" || model.id.trim() === "") {
      return [];
    }
    return [model.id.trim()];
  });
}

export function createOpenAIClient(options: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): ChatClient {
  const { apiKey, model, fetchImpl = fetch } = options;
  const baseUrl = (options.baseUrl ?? resolveOpenAIBaseUrl()).replace(/\/+$/, "");
  const chatCompletionsUrl = `${baseUrl}/v1/chat/completions`;

  return async (messages, tools) => {
    const response = await fetchImpl(chatCompletionsUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...resolveAttributionHeaders(baseUrl),
      },
      body: JSON.stringify({ model, messages, tools, stream: false }),
    });

    const body = await response.text();

    if (!response.ok) {
      const data = parseErrorBody(body);
      const detail = apiErrorMessage(data) ?? (body.trim() || response.statusText);
      const suffix = detail === "" ? "" : `: ${truncate(detail, 500)}`;
      throw new Error(`OpenAI API request failed (${response.status})${suffix}`);
    }

    const contentType = response.headers.get("content-type");
    return parseChatCompletion(parseSuccessBody(body, contentType));
  };
}

function parseSuccessBody(body: string, contentType: string | null): unknown {
  if (body.trim() === "") {
    throw new Error("OpenAI API returned an empty response body.");
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    if (
      contentType?.toLowerCase().includes("text/event-stream") ||
      body.split(/\r?\n/).some((line) => line.trimStart().startsWith("data:"))
    ) {
      return parseStreamingSuccessBody(body);
    }
    throw new Error("OpenAI API returned invalid JSON.");
  }
}

function parseStreamingSuccessBody(body: string): unknown {
  let content = "";
  let hasContent = false;
  let finishReason: string | undefined;
  let usage: ModelUsage | undefined;
  const toolCalls = new Map<number, ToolCall>();

  for (const line of body.split(/\r?\n/)) {
    const trimmedLine = line.trimStart();
    if (!trimmedLine.startsWith("data:")) {
      continue;
    }

    const payload = trimmedLine.slice("data:".length).trim();
    if (payload === "" || payload === "[DONE]") {
      continue;
    }

    let chunk: unknown;
    try {
      chunk = JSON.parse(payload) as unknown;
    } catch {
      throw new Error("OpenAI API returned invalid streaming JSON.");
    }

    if (!isRecord(chunk) || !Array.isArray(chunk.choices)) {
      throw new Error("OpenAI API streaming response has invalid data.");
    }

    if (chunk.usage !== undefined) {
      usage = parseUsage(chunk.usage);
    }

    const choice = chunk.choices[0];
    if (!isRecord(choice)) {
      continue;
    }

    if (typeof choice.finish_reason === "string" && choice.finish_reason !== "") {
      finishReason = choice.finish_reason;
    }

    if (!isRecord(choice.delta)) {
      continue;
    }

    const delta = choice.delta;
    if (typeof delta.content === "string") {
      content += delta.content;
      hasContent = true;
    }

    if (delta.tool_calls === undefined) {
      continue;
    }
    if (!Array.isArray(delta.tool_calls)) {
      throw new Error("OpenAI API streaming response has invalid tool_calls.");
    }

    for (const rawCall of delta.tool_calls) {
      if (
        !isRecord(rawCall) ||
        typeof rawCall.index !== "number" ||
        !Number.isInteger(rawCall.index) ||
        rawCall.index < 0
      ) {
        throw new Error("OpenAI API streaming response has an invalid tool call.");
      }

      const existing = toolCalls.get(rawCall.index) ?? {
        id: "",
        type: "function" as const,
        function: { name: "", arguments: "" },
      };

      if (rawCall.id !== undefined) {
        if (typeof rawCall.id !== "string" || rawCall.id === "") {
          throw new Error("OpenAI API streaming response has an invalid tool call.");
        }
        existing.id = rawCall.id;
      }
      if (rawCall.type !== undefined && rawCall.type !== "function") {
        throw new Error("OpenAI API streaming response has an invalid tool call.");
      }

      if (rawCall.function !== undefined) {
        if (!isRecord(rawCall.function)) {
          throw new Error("OpenAI API streaming response has an invalid tool call.");
        }
        if (rawCall.function.name !== undefined) {
          if (typeof rawCall.function.name !== "string") {
            throw new Error("OpenAI API streaming response has an invalid tool call.");
          }
          existing.function.name += rawCall.function.name;
        }
        if (rawCall.function.arguments !== undefined) {
          if (typeof rawCall.function.arguments !== "string") {
            throw new Error("OpenAI API streaming response has an invalid tool call.");
          }
          existing.function.arguments += rawCall.function.arguments;
        }
      }

      toolCalls.set(rawCall.index, existing);
    }
  }

  if (finishReason === undefined) {
    throw new Error("OpenAI API streaming response has no finish reason.");
  }

  const message: AssistantMessage = {
    role: "assistant",
    content: hasContent ? content : null,
  };
  if (toolCalls.size > 0) {
    message.tool_calls = [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => call);
  }

  return {
    choices: [{
      finish_reason: finishReason,
      message,
    }],
    ...(usage === undefined ? {} : { usage }),
  };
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

  const usage =
    isRecord(data) && data.usage !== undefined
      ? parseUsage(data.usage)
      : undefined;

  return {
    message,
    finishReason: choice.finish_reason,
    ...(usage === undefined ? {} : { usage }),
  };
}

function parseUsage(value: unknown): ModelUsage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const usage: ModelUsage = {};
  const promptTokens = value.prompt_tokens ?? value.promptTokens;
  if (isNonNegativeInteger(promptTokens)) {
    usage.promptTokens = promptTokens;
  }
  const completionTokens = value.completion_tokens ?? value.completionTokens;
  if (isNonNegativeInteger(completionTokens)) {
    usage.completionTokens = completionTokens;
  }
  const totalTokens = value.total_tokens ?? value.totalTokens;
  if (isNonNegativeInteger(totalTokens)) {
    usage.totalTokens = totalTokens;
  }

  return Object.keys(usage).length === 0 ? undefined : usage;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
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
