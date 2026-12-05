import { HttpError, isPlainObject } from "./http.js";
import { parseResponsesEvent, type ResponsesEvent } from "./schemas.js";

export class ResponsesSseDecoder {
  private readonly decoder = new TextDecoder();
  private buffer = "";

  push(chunk: Uint8Array | string): ResponsesEvent[] {
    this.buffer += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    return this.extract(false);
  }

  finish(): ResponsesEvent[] {
    this.buffer += this.decoder.decode();
    return this.extract(true);
  }

  private extract(flush: boolean): ResponsesEvent[] {
    const events: ResponsesEvent[] = [];
    let match = /\r?\n\r?\n/.exec(this.buffer);
    while (match) {
      const block = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const event = parseBlock(block);
      if (event) events.push(event);
      match = /\r?\n\r?\n/.exec(this.buffer);
    }

    if (flush && this.buffer.trim() !== "") {
      const event = parseBlock(this.buffer);
      if (event) events.push(event);
      this.buffer = "";
    }
    return events;
  }
}

export function collectResponsesSse(text: string): Record<string, unknown> {
  const decoder = new ResponsesSseDecoder();
  const events = [...decoder.push(text), ...decoder.finish()];
  let finalResponse: Record<string, unknown> | undefined;
  let outputText = "";
  const outputItems: Record<string, unknown>[] = [];

  for (const event of events) {
    assertSuccessfulEvent(event);
    // Only text deltas belong in output_text; function-call argument and
    // reasoning deltas also use a string `delta` field.
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
      outputText += event.delta;
    } else if (event.type === "response.output_text.done" && typeof event.text === "string") {
      outputText = event.text;
    } else if (event.type === "response.output_item.done" && isPlainObject(event.item)) {
      outputItems.push(event.item);
    } else if ((event.type === "response.completed" || event.type === "response.incomplete") && event.response) {
      finalResponse = event.response;
    }
  }

  if (!finalResponse) {
    throw new HttpError(502, "upstream_protocol_error", "Upstream SSE ended without a completed response");
  }

  const result = { ...finalResponse };
  // The backend may omit output items from the terminal event; rebuild them
  // from the streamed output_item.done events.
  if ((!Array.isArray(result.output) || result.output.length === 0) && outputItems.length > 0) {
    result.output = outputItems;
  }
  if (outputText) result.output_text = outputText;
  return result;
}

export function assertSuccessfulEvent(event: ResponsesEvent): void {
  if (event.type === "error") throw upstreamFailure(event.error ?? event);
  if (event.type === "response.failed") throw upstreamFailure(event.response?.error ?? event.error);
}

// `error` events carry code/message at the top level, `response.failed`
// carries them under response.error.
export function upstreamFailureMessage(error: unknown): string {
  if (isPlainObject(error) && typeof error.message === "string" && error.message) {
    return `Codex upstream response failed: ${error.message}`;
  }
  return "Codex upstream response failed";
}

function upstreamFailure(error: unknown): HttpError {
  return new HttpError(502, "upstream_error", upstreamFailureMessage(error));
}

function parseBlock(block: string): ResponsesEvent | undefined {
  const lines = block.split(/\r?\n/);
  const data: string[] = [];
  for (const line of lines) {
    if (line === "" || line.startsWith(":")) continue;
    if (line === "data") data.push("");
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (data.length === 0) return undefined;
  const raw = data.join("\n");
  if (raw === "[DONE]") return undefined;
  try {
    return parseResponsesEvent(JSON.parse(raw) as unknown);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "upstream_protocol_error", "Upstream sent malformed SSE JSON");
  }
}
