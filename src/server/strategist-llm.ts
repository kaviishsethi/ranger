import { randomUUID } from "node:crypto";
import { isObject } from "./http";

type ProviderName = "anthropic" | "openai";
interface ProviderConfig {
  provider: ProviderName;
  model: string;
  url: string;
  headers: Record<string, string>;
  useMaxTokens?: boolean;
}
type ProviderEnv = Record<string, string | undefined>;

const OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
const OPENCODE_GO_DEFAULT_MODEL = "deepseek-v4.1-flash";

function openCodeHeaders(url: string): Record<string, string> {
  try {
    const host = new URL(url).hostname;
    if (host === "opencode.ai" || host.endsWith(".opencode.ai")) {
      return { "user-agent": "ranger/1.0", "x-opencode-session": randomUUID() };
    }
  } catch {
    // Fall back to default headers.
  }
  return {};
}

function getProvider(env: ProviderEnv): ProviderConfig | null {
  const model = env.STRATEGIST_MODEL?.trim();
  const baseUrl = env.STRATEGIST_BASE_URL?.trim();
  const opencode = env.OPENCODE_GO_API_KEY?.trim() || env.OPENCODE_API_KEY?.trim();
  const openai = env.OPENAI_API_KEY?.trim();
  const anthropic = env.ANTHROPIC_API_KEY?.trim();
  if (baseUrl && (openai || opencode)) {
    const key = openai || opencode!;
    const clean = baseUrl.replace(/\/+$/, "");
    const url = `${clean}/chat/completions`;
    const isNativeOpenAi = /^https:\/\/api\.openai\.com(\/|$)/i.test(clean);
    return {
      provider: "openai",
      model: model || (opencode && !openai ? OPENCODE_GO_DEFAULT_MODEL : "gpt-5.4-mini"),
      url,
      headers: { Authorization: `Bearer ${key}`, ...openCodeHeaders(url) },
      useMaxTokens: !isNativeOpenAi,
    };
  }
  if (opencode) {
    const url = `${OPENCODE_GO_BASE_URL}/chat/completions`;
    return {
      provider: "openai",
      model: model || OPENCODE_GO_DEFAULT_MODEL,
      url,
      headers: { Authorization: `Bearer ${opencode}`, ...openCodeHeaders(url) },
      useMaxTokens: true,
    };
  }
  if (anthropic) return {
    provider: "anthropic", model: model || "claude-sonnet-5-5", url: "https://api.anthropic.com/v1/messages",
    headers: { "x-api-key": anthropic, "anthropic-version": "2023-06-01" },
  };
  if (openai) return {
    provider: "openai", model: model || "gpt-5.4-mini",
    url: "https://api.openai.com/v1/chat/completions",
    headers: { Authorization: `Bearer ${openai}` },
  };
  return null;
}

export function getStrategistProviderStatus(env: ProviderEnv = process.env) {
  const provider = getProvider(env);
  return { configured: provider !== null, provider: provider?.provider ?? null, model: provider?.model ?? null };
}

type ErrorCode = "provider_unconfigured" | "provider_error" | "invalid_response" | "invalid_tool_arguments" |
  "tool_error" | "turn_budget" | "tool_budget" | "simulation_budget" | "timeout" | "cancelled";

export class StrategistLlmError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = "StrategistLlmError";
  }
}

export type JsonSchema =
  | { type: "object"; properties: Record<string, JsonSchema>; required: readonly string[]; additionalProperties: false }
  | { type: "array"; items: JsonSchema; maxItems: number }
  | { type: "string"; enum?: readonly string[]; minLength?: number; maxLength?: number }
  | { type: "number" | "integer"; minimum?: number; maximum?: number }
  | { type: "boolean" };

export function objectSchema(properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

function conforms(value: unknown, schema: JsonSchema): boolean {
  switch (schema.type) {
    case "object":
      return isObject(value) && schema.required.every((key) => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([key, entry]) => Object.hasOwn(schema.properties, key) && conforms(entry, schema.properties[key]));
    case "array":
      return Array.isArray(value) && value.length <= schema.maxItems && value.every((entry) => conforms(entry, schema.items));
    case "string":
      return typeof value === "string" && (!schema.enum || schema.enum.includes(value)) &&
        value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);
    case "boolean":
      return typeof value === "boolean";
    case "integer":
    case "number":
      return typeof value === "number" && Number.isFinite(value) &&
        (schema.type === "number" || Number.isInteger(value)) &&
        value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  }
}

export interface StrategistTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  run: (args: Record<string, unknown>, signal: AbortSignal) => unknown | Promise<unknown>;
}

const MAX_TURNS = 8;
const MAX_TOOL_CALLS = 7;
const MAX_SIMULATIONS = 3;
const MAX_PROVIDER_MS = 25_000;
const MAX_TOOL_MS = 6_000;
const MAX_RUN_MS = 90_000;
const MAX_PROVIDER_BYTES = 1_048_576;

interface ToolCall { id: string; name: string; args: unknown }
interface Turn { assistant: unknown; text: string; calls: ToolCall[] }

function parseJson(text: string, code: ErrorCode, allowFence = false) {
  let raw = text.trim();
  if (allowFence && raw.startsWith("```")) {
    const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
    if (match) raw = match[1].trim();
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new StrategistLlmError(code, "Strategist returned malformed JSON.");
  }
}

function invalidResponse(): never {
  throw new StrategistLlmError("invalid_response", "Unexpected strategist provider response.");
}

function parseTurn(body: unknown, provider: ProviderName): Turn {
  if (!isObject(body)) return invalidResponse();
  if (provider === "anthropic") {
    if (!Array.isArray(body.content) || !["end_turn", "stop_sequence", "tool_use"].includes(String(body.stop_reason))) return invalidResponse();
    const calls: ToolCall[] = [];
    const texts: string[] = [];
    for (const block of body.content) {
      if (!isObject(block)) return invalidResponse();
      if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
      else if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        calls.push({ id: block.id, name: block.name, args: block.input });
      } else if (block.type !== "thinking" && block.type !== "redacted_thinking") return invalidResponse();
    }
    if (Boolean(calls.length) !== (body.stop_reason === "tool_use")) return invalidResponse();
    return { assistant: { role: "assistant", content: body.content }, text: texts.join("\n"), calls };
  }

  const choice = Array.isArray(body.choices) ? body.choices[0] : undefined;
  if (!isObject(choice) || !isObject(choice.message) || !["stop", "tool_calls"].includes(String(choice.finish_reason))) return invalidResponse();
  const { content, tool_calls: entries, refusal } = choice.message;
  if (refusal || content != null && typeof content !== "string" || entries !== undefined && !Array.isArray(entries)) return invalidResponse();
  const calls = (entries ?? []).map((entry): ToolCall => {
    if (!isObject(entry) || entry.type !== "function" || typeof entry.id !== "string" || !isObject(entry.function) ||
        typeof entry.function.name !== "string" || typeof entry.function.arguments !== "string") return invalidResponse();
    return { id: entry.id, name: entry.function.name, args: parseJson(entry.function.arguments, "invalid_tool_arguments") };
  });
  if (Boolean(calls.length) !== (choice.finish_reason === "tool_calls")) return invalidResponse();
  return { assistant: { ...choice.message, role: "assistant", content: content ?? null }, text: content ?? "", calls };
}

async function budgeted<T>(
  parent: AbortSignal, milliseconds: number, label: string, run: (signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, parent]);
  const reason = new StrategistLlmError("timeout", `${label} exceeded its time budget.`);
  const deadline = performance.now() + milliseconds;
  const timeout = setTimeout(() => controller.abort(reason), milliseconds);
  let onAbort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    const result = await Promise.race([
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
      Promise.resolve().then(() => { signal.throwIfAborted(); return run(signal); }),
    ]);
    if (performance.now() >= deadline) throw reason;
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function post(provider: ProviderConfig, payload: unknown, signal: AbortSignal, fetcher: typeof fetch) {
  try {
    const response = await fetcher(provider.url, {
      method: "POST", headers: { "content-type": "application/json", ...provider.headers },
      body: JSON.stringify(payload), signal, cache: "no-store", redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new StrategistLlmError("provider_error", `Strategist provider returned HTTP ${response.status}.`);
    }
    const reader = response.body?.getReader();
    if (!reader) return invalidResponse();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PROVIDER_BYTES) {
        await reader.cancel();
        return invalidResponse();
      }
      text += decoder.decode(value, { stream: true });
    }
    return parseTurn(parseJson(text + decoder.decode(), "invalid_response"), provider.provider);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof StrategistLlmError) throw error;
    throw new StrategistLlmError("provider_error", "Strategist provider request failed.");
  }
}

interface LoopOptions {
  system: string;
  prompt: string;
  tools: readonly StrategistTool[];
  finalSchema: JsonSchema;
  signal?: AbortSignal;
  env?: ProviderEnv;
  fetcher?: typeof fetch;
}

export async function runStrategistToolLoop(options: LoopOptions) {
  const provider = getProvider(options.env ?? process.env);
  if (!provider) throw new StrategistLlmError("provider_unconfigured", "No strategist LLM provider is configured.");
  const cancelling = new AbortController();
  const cancel = () => cancelling.abort(new StrategistLlmError("cancelled", "Strategist request cancelled."));
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await budgeted(cancelling.signal, MAX_RUN_MS, "Strategist run", async (signal) => {
      const anthropic = provider.provider === "anthropic";
      const messages: unknown[] = anthropic ? [] : [{ role: "system", content: options.system }];
      messages.push({ role: "user", content: options.prompt });
      // Structured final answers are terminal messages, never executed as tools.
      const submit = { name: "submit_research", description: "Finish research. Submit the final selection alone.",
        inputSchema: options.finalSchema };
      const schemas = [...options.tools, submit].map(({ name, description, inputSchema }) => anthropic
        ? { name, description, input_schema: inputSchema }
        : { type: "function", function: { name, description, parameters: inputSchema } });
      let used = 0;
      let simulations = 0;
      const ids = new Set<string>();

      for (let turns = 1; turns <= MAX_TURNS; turns++) {
        const tools = simulations === MAX_SIMULATIONS || used === MAX_TOOL_CALLS || turns === MAX_TURNS
          ? schemas.slice(-1) : schemas;
        const payload = anthropic
          ? { model: provider.model, system: options.system, messages, tools, max_tokens: 2048 }
          : provider.useMaxTokens
            ? { model: provider.model, messages, tools, max_tokens: 2048,
                // Keep the bounded response available for tool arguments and the final JSON.
                ...(provider.url.startsWith(OPENCODE_GO_BASE_URL + "/") && provider.model.startsWith("deepseek-")
                  ? { thinking: { type: "disabled" } } : {}) }
            : { model: provider.model, messages, tools, max_completion_tokens: 2048 };
        const turn = await budgeted(signal, MAX_PROVIDER_MS, "Provider call",
          (callSignal) => post(provider, payload, callSignal, options.fetcher ?? fetch));
        const submission = turn.calls.find((call) => call.name === submit.name);
        if (!turn.calls.length || submission) {
          if (submission && (!submission.id || ids.has(submission.id) || turn.calls.length !== 1)) return invalidResponse();
          const final = submission ? submission.args : parseJson(turn.text, "invalid_response", true);
          if (!isObject(final) || !conforms(final, options.finalSchema)) return invalidResponse();
          return { final, turns, toolCalls: used, simulations, provider: provider.provider, model: provider.model };
        }
        if (turns === MAX_TURNS) throw new StrategistLlmError("turn_budget", "Strategist exhausted its turn budget.");
        used += turn.calls.length;
        simulations += turn.calls.filter(({ name }) => name === "simulate_strategy_proposal").length;
        if (used > MAX_TOOL_CALLS) throw new StrategistLlmError("tool_budget", "Strategist exhausted its tool-call budget.");
        if (simulations > MAX_SIMULATIONS) throw new StrategistLlmError("simulation_budget", "Strategist exhausted its simulation budget.");

        const calls = turn.calls.map(({ id, name, args }) => {
          const tool = options.tools.find((tool) => tool.name === name);
          if (!id || ids.has(id) || !tool || !isObject(args) || !conforms(args, tool.inputSchema)) {
            throw new StrategistLlmError("invalid_tool_arguments", "Unknown tool, duplicate call ID or invalid arguments.");
          }
          ids.add(id);
          return { id, tool, args };
        });
        messages.push(turn.assistant);
        const results = [];
        for (const { id, tool, args } of calls) {
          const result = await budgeted(signal, MAX_TOOL_MS, "Tool call", async (toolSignal) => {
            try {
              return JSON.stringify(await tool.run(args, toolSignal)) ?? "null";
            } catch (error) {
              toolSignal.throwIfAborted();
              if (error instanceof StrategistLlmError) throw error;
              throw new StrategistLlmError("tool_error", `Strategist tool ${tool.name} failed.`);
            }
          });
          results.push(anthropic
            ? { type: "tool_result", tool_use_id: id, content: result }
            : { role: "tool", tool_call_id: id, content: result });
        }
        if (anthropic) messages.push({ role: "user", content: results });
        else messages.push(...results);
      }
      throw new StrategistLlmError("turn_budget", "Strategist exhausted its turn budget.");
    });
  } finally {
    options.signal?.removeEventListener("abort", cancel);
  }
}
