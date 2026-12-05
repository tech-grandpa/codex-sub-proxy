import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { chatFinishReason, toChatUsage, toolCallId } from "./chat.js";
import { HttpError, isPlainObject } from "./http.js";
import type { ResponsesEvent } from "./schemas.js";
import { assertSuccessfulEvent, ResponsesSseDecoder } from "./sse.js";

export interface StreamOptions {
  signal?: AbortSignal;
  idleTimeoutMs: number;
  includeUsage?: boolean;
}

export async function sendResponsesStream(
  res: ServerResponse,
  upstream: Response,
  options: StreamOptions,
): Promise<void> {
  writeSseHead(res);
  await pipeReadableStream(upstream.body, res, options);
}

export async function sendChatCompletionStream(
  res: ServerResponse,
  upstream: Response,
  model: string,
  options: StreamOptions,
): Promise<void> {
  writeSseHead(res);
  const base = { id: `chatcmpl_${randomUUID().replaceAll("-", "")}`, created: Math.floor(Date.now() / 1000), model };
  await writeChatChunk(res, { ...base, delta: { role: "assistant" }, finishReason: null });

  const decoder = new ResponsesSseDecoder();
  const state: ChatStreamState = { toolCalls: [], toolCallsByKey: new Map() };
  try {
    if (upstream.body) {
      const reader = upstream.body.getReader();
      let completed = false;
      try {
        while (true) {
          const result = await readWithDeadline(reader, options);
          if (result.done) {
            completed = true;
            break;
          }
          for (const event of decoder.push(result.value)) await writeChatEvent(res, base, event, state);
        }
        for (const event of decoder.finish()) await writeChatEvent(res, base, event, state);
      } finally {
        if (!completed) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
    if (state.finalResponse === undefined) {
      throw new HttpError(502, "upstream_error", "Codex upstream stream ended before the response completed");
    }
  } catch (error) {
    // A caller disconnect has nobody left to tell.
    if (options.signal?.aborted || res.destroyed) throw error;
    // Headers are already sent, so report the failure in-band the way OpenAI
    // does: OpenAI SDKs raise an error when a chunk carries an `error` field.
    // The stream deliberately ends without a finish_reason or [DONE].
    const failure = chatStreamFailure(error);
    await writeWithBackpressure(res, `data: ${JSON.stringify({ error: failure })}\n\n`);
    res.end();
    throw error;
  }

  await writeChatChunk(res, {
    ...base,
    delta: {},
    finishReason: chatFinishReason(state.finalResponse, state.toolCalls.length > 0),
  });
  const usage = options.includeUsage ? toChatUsage(state.finalResponse.usage) : undefined;
  if (usage) {
    await writeWithBackpressure(
      res,
      `data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [], usage })}\n\n`,
    );
  }
  await writeWithBackpressure(res, "data: [DONE]\n\n");
  res.end();
}

function chatStreamFailure(error: unknown): { type: string; message: string } {
  if (error instanceof HttpError) return { type: error.code, message: error.message };
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return { type: "upstream_timeout", message: "Codex upstream stream timed out" };
  }
  return { type: "upstream_error", message: "Codex upstream stream was interrupted" };
}

async function pipeReadableStream(
  stream: ReadableStream<Uint8Array> | null,
  res: ServerResponse,
  options: StreamOptions,
): Promise<void> {
  if (!stream) {
    res.end();
    return;
  }
  const reader = stream.getReader();
  let completed = false;
  try {
    while (true) {
      const result = await readWithDeadline(reader, options);
      if (result.done) {
        completed = true;
        break;
      }
      await writeWithBackpressure(res, Buffer.from(result.value));
    }
    res.end();
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readWithDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  options: StreamOptions,
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>> {
  const timeout = AbortSignal.timeout(options.idleTimeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  if (signal.aborted) throw signal.reason;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (result) => {
        cleanup();
        resolve(result);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function writeSseHead(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
}

async function writeChatEvent(
  res: ServerResponse,
  base: Pick<ChatChunkOptions, "id" | "created" | "model">,
  event: ResponsesEvent,
  state: ChatStreamState,
): Promise<void> {
  assertSuccessfulEvent(event);
  const write = (delta: Record<string, unknown>) => writeChatChunk(res, { ...base, delta, finishReason: null });

  switch (event.type) {
    case "response.output_text.delta":
      if (typeof event.delta === "string") await write({ content: event.delta });
      return;

    case "response.refusal.delta":
      if (typeof event.delta === "string") await write({ refusal: event.delta });
      return;

    case "response.output_text.annotation.added":
      if (event.annotation !== undefined) await write({ annotations: [event.annotation] });
      return;

    case "response.output_item.added":
      if (isFunctionCall(event.item)) {
        const keys = toolCallKeys(event, event.item);
        if (!findToolCall(state, keys)) await startToolCall(state, write, event.item, keys, "");
      }
      return;

    case "response.function_call_arguments.delta": {
      // Deltas for a call that was never announced are dropped here;
      // response.output_item.done delivers that call in full.
      const call = findToolCall(state, toolCallKeys(event));
      if (call && typeof event.delta === "string") await appendArguments(call, write, event.delta);
      return;
    }

    case "response.output_item.done":
      if (isFunctionCall(event.item)) {
        const keys = toolCallKeys(event, event.item);
        const finalArguments = typeof event.item.arguments === "string" ? event.item.arguments : "";
        const call = findToolCall(state, keys);
        if (!call) {
          await startToolCall(state, write, event.item, keys, finalArguments);
        } else if (finalArguments.startsWith(call.arguments)) {
          await appendArguments(call, write, finalArguments.slice(call.arguments.length));
        }
      } else if (event.item && event.item.type !== "message" && event.item.type !== "reasoning") {
        // Output without a chat equivalent (image generation, ...) is exposed
        // verbatim once complete instead of being dropped.
        await write({ response_output: [event.item] });
      }
      return;

    case "response.completed":
    case "response.incomplete":
      state.finalResponse = event.response ?? {};
      return;
  }
}

type ChatDeltaWriter = (delta: Record<string, unknown>) => Promise<void>;

interface StreamedToolCall {
  index: number;
  arguments: string;
}

interface ChatStreamState {
  // Tool calls are looked up by upstream item id and output index, so argument
  // deltas always land on the chat tool_call they belong to.
  toolCalls: StreamedToolCall[];
  toolCallsByKey: Map<string, StreamedToolCall>;
  finalResponse?: Record<string, unknown>;
}

async function startToolCall(
  state: ChatStreamState,
  write: ChatDeltaWriter,
  item: Record<string, unknown>,
  keys: string[],
  args: string,
): Promise<void> {
  const call = { index: state.toolCalls.length, arguments: args };
  state.toolCalls.push(call);
  for (const key of keys) state.toolCallsByKey.set(key, call);
  await write({
    tool_calls: [
      {
        index: call.index,
        id: toolCallId(item),
        type: "function",
        function: { name: typeof item.name === "string" ? item.name : "", arguments: args },
      },
    ],
  });
}

async function appendArguments(call: StreamedToolCall, write: ChatDeltaWriter, delta: string): Promise<void> {
  if (!delta) return;
  call.arguments += delta;
  await write({ tool_calls: [{ index: call.index, function: { arguments: delta } }] });
}

function findToolCall(state: ChatStreamState, keys: string[]): StreamedToolCall | undefined {
  for (const key of keys) {
    const call = state.toolCallsByKey.get(key);
    if (call) return call;
  }
  return undefined;
}

function toolCallKeys(event: ResponsesEvent, item?: Record<string, unknown>): string[] {
  const keys: string[] = [];
  const itemId = item?.id ?? event.item_id;
  if (typeof itemId === "string") keys.push(`id:${itemId}`);
  if (typeof event.output_index === "number") keys.push(`index:${event.output_index}`);
  return keys;
}

function isFunctionCall(value: unknown): value is { type: "function_call"; [key: string]: unknown } {
  return isPlainObject(value) && value.type === "function_call";
}

interface ChatChunkOptions {
  id: string;
  created: number;
  model: string;
  delta: Record<string, unknown>;
  finishReason: string | null;
}

async function writeChatChunk(res: ServerResponse, options: ChatChunkOptions): Promise<void> {
  await writeWithBackpressure(
    res,
    `data: ${JSON.stringify({
      id: options.id,
      object: "chat.completion.chunk",
      created: options.created,
      model: options.model,
      choices: [{ index: 0, delta: options.delta, finish_reason: options.finishReason }],
    })}\n\n`,
  );
}

async function writeWithBackpressure(res: ServerResponse, chunk: string | Buffer): Promise<void> {
  if (res.destroyed) throw new Error("Downstream connection closed");
  if (res.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onError);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Downstream connection closed"));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onError);
  });
}
