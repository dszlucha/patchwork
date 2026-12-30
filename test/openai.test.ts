import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createOpenAIClient,
  listOpenAIModels,
  type ChatMessage,
  type FetchLike,
  type ToolDefinition,
} from "../src/openai.ts";

const API_KEY = "sk-test-secret-do-not-log";

const messages: ChatMessage[] = [
  { role: "system", content: "You are a test." },
  { role: "user", content: "Read a file." },
];

const tools: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a file.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
];

type CapturedRequest = {
  url: string;
  init: RequestInit | undefined;
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function fakeFetch(
  handler: (request: CapturedRequest) => Response | Promise<Response>,
): { fetchImpl: FetchLike; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const request: CapturedRequest = { url, init };
    requests.push(request);
    return handler(request);
  };

  return { fetchImpl, requests };
}

test("sends a Chat Completions request and parses tool calls", async () => {
  const toolCall = {
    id: "call_1",
    type: "function",
    function: { name: "read_file", arguments: '{"path":"a.txt"}' },
  };
  const { fetchImpl, requests } = fakeFetch(() =>
    jsonResponse({
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [toolCall],
          },
          finish_reason: "tool_calls",
        },
      ],
    }),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });
  const response = await chat(messages, tools);

  assert.deepEqual(response, {
    message: {
      role: "assistant",
      content: null,
      tool_calls: [toolCall],
    },
    finishReason: "tool_calls",
  });

  const request = requests[0];
  assert.ok(request);
  assert.equal(request.url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(request.init?.method, "POST");

  const headers = new Headers(request.init?.headers);
  assert.equal(headers.get("authorization"), `Bearer ${API_KEY}`);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("http-referer"), null);
  assert.equal(headers.get("x-title"), null);

  assert.deepEqual(JSON.parse(String(request.init?.body)), {
    model: "test-model",
    messages,
    tools,
    stream: false,
  });
});

test("parses chat completion usage without requiring provider-specific fields", async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({
      choices: [
        {
          message: { role: "assistant", content: "Done." },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 18,
        total_tokens: 138,
      },
    }),
  );
  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });

  const response = await chat(messages, tools);
  assert.deepEqual(response.usage, {
    promptTokens: 120,
    completionTokens: 18,
    totalTokens: 138,
  });
});

test("adds attribution headers only for OpenRouter chat requests", async () => {
  const { fetchImpl, requests } = fakeFetch(() =>
    jsonResponse({
      choices: [
        {
          message: { role: "assistant", content: "Hello" },
          finish_reason: "stop",
        },
      ],
    }),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    baseUrl: "https://openrouter.ai/api/v1",
    fetchImpl,
  });
  await chat(messages, tools);

  const headers = new Headers(requests[0]?.init?.headers);
  assert.equal(headers.get("http-referer"), "https://github.com/dszlucha/patchwork");
  assert.equal(headers.get("x-title"), "Patchwork");
});

test("parses an SSE text response", async () => {
  const { fetchImpl } = fakeFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"role":"assistant","content":"All "},"finish_reason":null}]}',
      "",
      'data: {"choices":[{"delta":{"content":"done."},"finish_reason":null}]}',
      "",
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":42,"completion_tokens":7,"total_tokens":49}}',
      "",
      "data: [DONE]",
      "",
    ].join("\n")),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });

  const response = await chat(messages, tools);
  assert.deepEqual(response, {
    message: { role: "assistant", content: "All done." },
    finishReason: "stop",
    usage: {
      promptTokens: 42,
      completionTokens: 7,
      totalTokens: 49,
    },
  });
});

test("parses an SSE tool-call response", async () => {
  const { fetchImpl } = fakeFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_","arguments":"{\\"path\\":"}}]},"finish_reason":null}]}',
      "",
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"\\"a.txt\\"}"}}]},"finish_reason":null}]}',
      "",
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      "",
      "data: [DONE]",
      "",
    ].join("\n")),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });

  const response = await chat(messages, tools);
  assert.deepEqual(response, {
    message: {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "call_1",
        type: "function",
        function: { name: "read_file", arguments: '{"path":"a.txt"}' },
      }],
    },
    finishReason: "tool_calls",
  });
});

test("rejects malformed SSE success responses", async () => {
  const cases: Array<[string, () => Response, RegExp]> = [
    [
      "invalid streaming JSON",
      () => sseResponse("data: not-json\n\ndata: [DONE]\n"),
      /invalid streaming JSON/,
    ],
    [
      "missing finish reason",
      () =>
        sseResponse(
          'data: {"choices":[{"delta":{"role":"assistant","content":"partial"}}]}\n',
        ),
      /no finish reason/,
    ],
  ];

  for (const [label, makeResponse, pattern] of cases) {
    const { fetchImpl } = fakeFetch(makeResponse);
    const chat = createOpenAIClient({
      apiKey: API_KEY,
      model: "test-model",
      fetchImpl,
    });
    await assert.rejects(chat(messages, tools), pattern, label);
  }
});

test("parses a final text response without tool_calls", async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({
      choices: [
        {
          message: { role: "assistant", content: "All done." },
          finish_reason: "stop",
        },
      ],
    }),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });
  const response = await chat(messages, tools);

  assert.deepEqual(response, {
    message: { role: "assistant", content: "All done." },
    finishReason: "stop",
  });
});

test("surfaces API error messages without exposing the key", async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse(
      {
        error: {
          message: "Incorrect API key provided.",
          type: "invalid_request_error",
        },
      },
      401,
    ),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });

  await assert.rejects(chat(messages, tools), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "OpenAI API request failed (401): Incorrect API key provided.");
    assert.equal(error.message.includes(API_KEY), false);
    return true;
  });
});

test("includes plain-text error bodies for failed requests", async () => {
  const { fetchImpl } = fakeFetch(
    () =>
      new Response("upstream unavailable\n", {
        status: 503,
        statusText: "Service Unavailable",
      }),
  );

  const chat = createOpenAIClient({
    apiKey: API_KEY,
    model: "test-model",
    fetchImpl,
  });

  await assert.rejects(
    chat(messages, tools),
    /OpenAI API request failed \(503\): upstream unavailable/,
  );
});

test("rejects malformed success responses", async () => {
  const cases: Array<[string, () => Response, RegExp]> = [
    ["invalid JSON", () => new Response("not json", { status: 200 }), /invalid JSON/],
    ["empty body", () => new Response("", { status: 200 }), /empty response body/],
    ["missing choices", () => jsonResponse({}), /no choices/],
    ["empty choices", () => jsonResponse({ choices: [] }), /no choices/],
    [
      "missing message",
      () => jsonResponse({ choices: [{ finish_reason: "stop" }] }),
      /invalid choice/,
    ],
    [
      "missing finish reason",
      () =>
        jsonResponse({
          choices: [{ message: { role: "assistant", content: "hi" } }],
        }),
      /invalid choice/,
    ],
    [
      "wrong role",
      () =>
        jsonResponse({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "user", content: "hi" },
            },
          ],
        }),
      /invalid assistant message/,
    ],
    [
      "non-string content",
      () =>
        jsonResponse({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: 123 },
            },
          ],
        }),
      /invalid assistant message/,
    ],
    [
      "non-array tool_calls",
      () =>
        jsonResponse({
          choices: [
            {
              finish_reason: "tool_calls",
              message: { role: "assistant", content: null, tool_calls: {} },
            },
          ],
        }),
      /invalid tool_calls/,
    ],
    [
      "incomplete tool call",
      () =>
        jsonResponse({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "read_file" },
                  },
                ],
              },
            },
          ],
        }),
      /invalid tool call at index 0/,
    ],
  ];

  for (const [label, makeResponse, pattern] of cases) {
    const { fetchImpl } = fakeFetch(makeResponse);
    const chat = createOpenAIClient({
      apiKey: API_KEY,
      model: "test-model",
      fetchImpl,
    });
    await assert.rejects(chat(messages, tools), pattern, label);
  }
});

test("lists model IDs for the configured base URL", async () => {
  const { fetchImpl, requests } = fakeFetch(() =>
    jsonResponse({
      data: [
        { id: "model-one" },
        { id: " model-two " },
        { id: "" },
        { name: "missing-id" },
      ],
    }),
  );

  const models = await listOpenAIModels({
    apiKey: API_KEY,
    baseUrl: "http://localhost:11434/",
    fetchImpl,
  });

  assert.deepEqual(models, ["model-one", "model-two"]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, "http://localhost:11434/v1/models");
  assert.equal(requests[0]?.init?.method, "GET");
  const headers = new Headers(requests[0]?.init?.headers);
  assert.equal(headers.get("authorization"), `Bearer ${API_KEY}`);
  assert.equal(headers.get("http-referer"), null);
  assert.equal(headers.get("x-title"), null);
});

test("adds attribution headers to OpenRouter model requests", async () => {
  const { fetchImpl, requests } = fakeFetch(() =>
    jsonResponse({
      data: [{ id: "openrouter/model" }],
    }),
  );

  const models = await listOpenAIModels({
    apiKey: API_KEY,
    baseUrl: "https://openrouter.ai/api/v1",
    fetchImpl,
  });

  assert.deepEqual(models, ["openrouter/model"]);
  const headers = new Headers(requests[0]?.init?.headers);
  assert.equal(headers.get("http-referer"), "https://github.com/dszlucha/patchwork");
  assert.equal(headers.get("x-title"), "Patchwork");
});

test("rejects malformed model list responses", async () => {
  const cases: Array<[string, () => Response, RegExp]> = [
    ["empty body", () => new Response("", { status: 200 }), /empty response body/],
    ["invalid JSON", () => new Response("not json", { status: 200 }), /invalid JSON/],
    ["missing data", () => jsonResponse({}), /invalid data/],
    ["non-array data", () => jsonResponse({ data: {} }), /invalid data/],
  ];

  for (const [label, makeResponse, pattern] of cases) {
    const { fetchImpl } = fakeFetch(makeResponse);
    await assert.rejects(
      listOpenAIModels({
        apiKey: API_KEY,
        baseUrl: "http://localhost:11434",
        fetchImpl,
      }),
      pattern,
      label,
    );
  }
});

test("surfaces model list API errors without exposing the key", async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse(
      { error: { message: "Model discovery is unavailable." } },
      403,
    ),
  );

  await assert.rejects(
    listOpenAIModels({
      apiKey: API_KEY,
      baseUrl: "http://localhost:11434",
      fetchImpl,
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "OpenAI API request failed (403): Model discovery is unavailable.",
      );
      assert.equal(error.message.includes(API_KEY), false);
      return true;
    },
  );
});
