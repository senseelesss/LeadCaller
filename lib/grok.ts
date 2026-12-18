export interface GrokMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: GrokToolCall[];
}

export interface GrokToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface GrokToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface GrokChatOptions {
  messages: GrokMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  tools?: GrokToolDefinition[];
  jsonMode?: boolean;
  timeoutMs?: number;
}

export interface GrokChatResult {
  content: string;
  toolCalls: GrokToolCall[];
  model: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

const DEFAULT_XAI_BASE_URL = "https://api.x.ai/v1";

export function isGrokConfigured(): boolean {
  return Boolean(process.env.XAI_API_KEY && process.env.XAI_API_KEY.trim().length > 0);
}

/**
 * Resolve the xAI model for live calls.
 * Prefers an explicit override, then `process.env.XAI_MODEL`.
 * Never silently hardcodes a model id — ask on-site when unset.
 */
export function getGrokModel(override?: string): string {
  const model = override?.trim() || process.env.XAI_MODEL?.trim();
  if (!model) {
    throw new Error(
      "XAI_MODEL is not set. Ask on-site for the current model id before making live xAI calls (do not assume grok-3-mini)."
    );
  }
  return model;
}

/** Non-throwing peek for status / health UIs. */
export function peekGrokModel(override?: string): string | null {
  const model = override?.trim() || process.env.XAI_MODEL?.trim();
  return model || null;
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("Could not extract valid JSON object from Grok response");
  }
}

export async function callGrokChat(options: GrokChatOptions): Promise<GrokChatResult> {
  const apiKey = process.env.XAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("XAI_API_KEY is not configured");
  }

  const baseUrl = (process.env.XAI_BASE_URL?.trim() || DEFAULT_XAI_BASE_URL).replace(/\/$/, "");
  const model = getGrokModel(options.model);
  const timeoutMs = options.timeoutMs ?? 18_000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const body: Record<string, unknown> = {
    model,
    messages: options.messages,
    temperature: options.temperature ?? 0.2,
  };

  if (options.maxTokens) {
    body.max_tokens = options.maxTokens;
  }
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = "auto";
  }
  if (options.jsonMode) {
    body.response_format = { type: "json_object" };
  }

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`xAI API error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: GrokToolCall[];
        };
      }>;
      usage?: GrokChatResult["usage"];
    };

    const msg = data.choices?.[0]?.message;
    if (!msg) {
      throw new Error("xAI API returned empty choices");
    }

    return {
      content: msg.content ?? "",
      toolCalls: msg.tool_calls ?? [],
      model: data.model ?? model,
      usage: data.usage,
    };
  } finally {
    clearTimeout(timer);
  }
}
