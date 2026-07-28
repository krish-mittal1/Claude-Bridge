import * as vscode from "vscode";

export type ChatLine = { role: "user" | "assistant" | "status"; text: string };

const KEY = "claudeBridge.chatHistory";
const MAX_LINES = 200;

export function loadHistory(context: vscode.ExtensionContext): ChatLine[] {
  return context.globalState.get<ChatLine[]>(KEY, []);
}

export async function appendHistory(
  context: vscode.ExtensionContext,
  line: ChatLine
): Promise<ChatLine[]> {
  const prev = loadHistory(context);
  const next = [...prev, line].slice(-MAX_LINES);
  await context.globalState.update(KEY, next);
  return next;
}

export async function clearHistory(context: vscode.ExtensionContext): Promise<void> {
  await context.globalState.update(KEY, []);
}
