import * as vscode from "vscode";

export function getClaudeConfig(): { baseUrl: string; profiles: string[] } {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  return {
    baseUrl: cfg.get<string>("claudeProxyUrl", "http://127.0.0.1:8010"),
    profiles: cfg.get<string[]>("claudeProfiles", ["default"]),
  };
}

export async function claudeCompletion(
  prompt: string,
  profileId: string
): Promise<{ ok: true; content: string } | { ok: false; status: number; body: string }> {
  const { baseUrl } = getClaudeConfig();
  const url = `${baseUrl.replace(/\/$/, "")}/v1/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Claude-Profile": profileId,
    },
    body: JSON.stringify({
      claude_profile_id: profileId,
      messages: [{ role: "user", content: prompt }],
      model: "claude-3-sonnet",
    }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await res.text();
  if (!res.ok) {
    return { ok: false, status: res.status, body: text };
  }
  try {
    const data = JSON.parse(text) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content || "";
    return { ok: true, content };
  } catch {
    return { ok: false, status: 500, body: text };
  }
}

/**
 * Stream a Claude completion via SSE.
 * Yields text deltas as they arrive from the proxy.
 * Throws an error with `.status` set to 429 on rate-limit so callers can rotate profiles.
 */
export async function* claudeStream(
  prompt: string,
  profileId: string,
  opts?: { signal?: AbortSignal }
): AsyncGenerator<string, void, unknown> {
  const { baseUrl } = getClaudeConfig();
  const url = `${baseUrl.replace(/\/$/, "")}/v1/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Claude-Profile": profileId,
    },
    body: JSON.stringify({
      claude_profile_id: profileId,
      messages: [{ role: "user", content: prompt }],
      model: "claude-3-sonnet",
      stream: true,
    }),
    signal: opts?.signal ?? AbortSignal.timeout(120000),
  });

  if (!res.ok) {
    const body = await res.text();
    const err = Object.assign(new Error(`Claude ${res.status}: ${body}`), { status: res.status });
    throw err;
  }

  if (!res.body) {
    throw new Error("No streaming body in proxy response");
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
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") {
          if (
            full.toLowerCase().includes("session expired") ||
            full.toLowerCase().includes("re-initializing claude")
          ) {
            throw Object.assign(new Error(full), { status: 503, code: "session_expired" });
          }
          return;
        }
        try {
          const chunk = JSON.parse(data) as {
            choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
          };
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            full += delta;
            yield delta;
          }
        } catch {
          // malformed SSE chunk — skip
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (
    full.toLowerCase().includes("session expired") ||
    full.toLowerCase().includes("re-initializing claude")
  ) {
    throw Object.assign(new Error(full), { status: 503, code: "session_expired" });
  }
}

export async function initClaudeProfile(profileId: string): Promise<void> {
  const { baseUrl } = getClaudeConfig();
  const url = `${baseUrl.replace(/\/$/, "")}/profiles/${encodeURIComponent(profileId)}/init`;
  const res = await fetch(url, { method: "POST", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) {
    throw new Error(`Profile init failed: ${await res.text()}`);
  }
}

export async function resetClaudeBrowser(profileId?: string): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  const pid = profileId || cfg.get<string>("activeClaudeProfile", "default");
  const { baseUrl } = getClaudeConfig();
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/reset`, {
    method: "POST",
    headers: { "X-Claude-Profile": pid },
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    throw new Error(`Claude reset failed: ${await res.text()}`);
  }
}

export async function proxyHealth(): Promise<string> {
  const { baseUrl } = getClaudeConfig();
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/health`, {
    signal: AbortSignal.timeout(5000),
  });
  return await res.text();
}

export async function fetchProfileIds(): Promise<string[]> {
  const { baseUrl } = getClaudeConfig();
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/profiles`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { profiles?: string[] } | string[];
  if (Array.isArray(data)) return data;
  return data.profiles ?? [];
}
