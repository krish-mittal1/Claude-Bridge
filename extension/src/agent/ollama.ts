import * as vscode from "vscode";

function mapNetworkError(e: unknown): never {
  const msg = String(e);
  if (
    msg.includes("ECONNREFUSED") ||
    msg.includes("fetch failed") ||
    msg.includes("Failed to fetch") ||
    msg.includes("NetworkError") ||
    msg.includes("net::ERR")
  ) {
    throw new Error(`Ollama is not running. Start it with:\n  ollama serve`);
  }
  if (msg.includes("TimeoutError") || msg.includes("AbortError") || msg.includes("aborted")) {
    if (msg.includes("AbortError") || msg.includes("aborted") || msg.includes("Stopped")) {
      throw new Error("Stopped by user");
    }
    throw new Error(
      `Ollama timed out (90 s). The model may be overloaded or the context too large.`
    );
  }
  throw e instanceof Error ? e : new Error(String(e));
}

export type OllamaCallOpts = {
  formatJson?: boolean;
  signal?: AbortSignal;
  /** Cap generation length — keep small for the router. */
  numPredict?: number;
  temperature?: number;
};

export async function ollamaChat(
  baseUrl: string,
  model: string,
  messages: { role: string; content: string }[],
  opts?: OllamaCallOpts
): Promise<string> {
  const url = `${baseUrl.replace(/\/$/, "")}/api/chat`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        ...(opts?.formatJson === false ? {} : { format: "json" }),
        options: {
          temperature: opts?.temperature ?? 0.1,
          num_predict: opts?.numPredict ?? 256,
        },
      }),
      signal: opts?.signal ?? AbortSignal.timeout(90_000),
    });
  } catch (e: unknown) {
    mapNetworkError(e);
  }
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Ollama ${res.status}: ${t}`);
  }
  const data = (await res.json()) as { message?: { content?: string } };
  return data.message?.content?.trim() || "";
}

/** Stream NDJSON chat chunks from Ollama. Yields content deltas. */
export async function* ollamaChatStream(
  baseUrl: string,
  model: string,
  messages: { role: string; content: string }[],
  opts?: OllamaCallOpts
): AsyncGenerator<string, string, unknown> {
  const url = `${baseUrl.replace(/\/$/, "")}/api/chat`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(opts?.formatJson === false ? {} : { format: "json" }),
        options: {
          temperature: opts?.temperature ?? 0.1,
          // Router should emit one tiny JSON object — long gens are the main lag.
          num_predict: opts?.numPredict ?? (opts?.formatJson === false ? 512 : 220),
        },
      }),
      signal: opts?.signal ?? AbortSignal.timeout(90_000),
    });
  } catch (e: unknown) {
    mapNetworkError(e);
  }
  if (!res.ok) {
    throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  }
  if (!res.body) {
    throw new Error("No streaming body from Ollama");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reader = (res.body as any).getReader() as {
    read(): Promise<{ done: boolean; value: Uint8Array | undefined }>;
    releaseLock(): void;
  };
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const chunk = JSON.parse(line) as {
            message?: { content?: string };
            done?: boolean;
          };
          const delta = chunk.message?.content;
          if (delta) {
            full += delta;
            yield delta;
          }
        } catch {
          /* skip bad line */
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  return full.trim();
}

export function getOllamaConfig(): { baseUrl: string; model: string } {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  return {
    baseUrl: cfg.get<string>("ollamaUrl", "http://127.0.0.1:11434"),
    model: cfg.get<string>("ollamaModel", "qwen2.5-coder:3b"),
  };
}
