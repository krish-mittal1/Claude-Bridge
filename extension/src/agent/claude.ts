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

export async function initClaudeProfile(profileId: string): Promise<void> {
  const { baseUrl } = getClaudeConfig();
  const url = `${baseUrl.replace(/\/$/, "")}/profiles/${encodeURIComponent(profileId)}/init`;
  const res = await fetch(url, { method: "POST" });
  if (!res.ok) {
    throw new Error(`Profile init failed: ${await res.text()}`);
  }
}

export async function proxyHealth(): Promise<string> {
  const { baseUrl } = getClaudeConfig();
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/health`);
  return await res.text();
}
