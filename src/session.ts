import { mkdir, appendFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatMessage, ModelUsage, ToolDefinition } from "./openai.ts";
import type { ToolResult } from "./tools.ts";

export type RunSummary = {
  status: "success" | "error";
  startedAt: string;
  endedAt: string;
  elapsedMs: number;
  modelCalls: number;
  maxModelCalls: number;
  toolCalls: number;
  toolSuccesses: number;
  toolErrors: number;
  readOnlyToolCalls: number;
  mutatingToolCalls: number;
  finishReasons: string[];
  usage: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    latestPromptTokens?: number;
    peakPromptTokens?: number;
  };
  conversationMessages: number;
};

export type SessionEvent =
  | {
      type: "session.start";
      timestamp: string;
      schemaVersion: 1;
      sessionId: string;
      workspace: string;
      task: string;
      model: string;
      maxModelCalls: number;
      autoApprove: boolean;
    }
  | {
      type: "model.request";
      timestamp: string;
      schemaVersion: 1;
      callNumber: number;
      messages: ChatMessage[];
      tools: ToolDefinition[];
    }
  | {
      type: "model.response";
      timestamp: string;
      schemaVersion: 1;
      callNumber: number;
      finishReason: string;
      message: ChatMessage;
      usage?: ModelUsage;
    }
  | {
      type: "tool.result";
      timestamp: string;
      schemaVersion: 1;
      callNumber: number;
      callId: string;
      name: string;
      arguments: string;
      result: ToolResult;
    }
  | {
      type: "session.end";
      timestamp: string;
      schemaVersion: 1;
      status: "success" | "error";
      answer?: string;
      error?: string;
      summary?: RunSummary;
    };

export type SessionRecorder = {
  record(event: SessionEvent): Promise<void>;
};

export async function createJsonlSessionRecorder(options: {
  sessionDir: string;
  sessionId?: string;
  metadata: {
    workspace: string;
    task: string;
    model: string;
    maxModelCalls: number;
    autoApprove: boolean;
  };
}): Promise<{ recorder: SessionRecorder; filePath: string }> {
  const sessionDir = path.resolve(options.sessionDir);
  await mkdir(sessionDir, { recursive: true });

  const sessionId = options.sessionId ?? randomUUID();
  const timestamp = new Date().toISOString();
  const fileName = `patchwork-${timestamp.replace(/[:.]/g, "-")}-${sessionId}.jsonl`;
  const filePath = path.join(sessionDir, fileName);

  const recorder: SessionRecorder = {
    async record(event) {
      await appendFile(filePath, `${JSON.stringify(event)}\n`, "utf8");
    },
  };

  await recorder.record({
    type: "session.start",
    timestamp,
    schemaVersion: 1,
    sessionId,
    ...options.metadata,
  });

  return { recorder, filePath };
}
