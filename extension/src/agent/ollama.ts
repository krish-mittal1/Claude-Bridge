import * as vscode from "vscode";

export async function ollamaChat(
  baseUrl: string,
  model: string,
  messages: { role: string; content: string }[]
): Promise<string> {
  const url = `${baseUrl.replace(/\/$/, "")}/api/chat`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, stream: false }),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Ollama ${res.status}: ${t}`);
  }
  const data = (await res.json()) as { message?: { content?: string } };
  return data.message?.content?.trim() || "";
}

export function getOllamaConfig(): { baseUrl: string; model: string } {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  return {
    baseUrl: cfg.get<string>("ollamaUrl", "http://127.0.0.1:11434"),
    model: cfg.get<string>("ollamaModel", "llama3.2"),
  };
}
