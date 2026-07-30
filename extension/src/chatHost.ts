import * as path from "path";
import * as vscode from "vscode";
import { AgentController, UiMessage } from "./agent/controller";
import { initClaudeProfile, fetchProfileIds, resetClaudeBrowser } from "./agent/claude";
import { getOllamaConfig } from "./agent/ollama";
import { appendHistory, clearHistory, loadHistory } from "./history";
import { checkHealth } from "./health";
import { getWebviewHtml } from "./webviewHtml";
import { captureActiveTerminalText, startProxyTerminal } from "./proxyBoot";

export { startProxyTerminal } from "./proxyBoot";

export class ChatHost {
  private controller?: AgentController;
  private healthTimer?: ReturnType<typeof setInterval>;
  private lastUserMessage = "";

  constructor(
    private readonly context: vscode.ExtensionContext,
    private webview: vscode.Webview
  ) {}

  async activate(): Promise<void> {
    this.controller = new AgentController((msg) => this.onUiMessage(msg));

    const cfg = vscode.workspace.getConfiguration("claudeBridge");
    const model = cfg.get<string>("ollamaModel", "qwen2.5-coder:3b");
    const profiles = await this.resolveProfiles();
    const activeProfile = cfg.get<string>("activeClaudeProfile", profiles[0] || "default");
    const health = await checkHealth();
    const quickActions = cfg.get<string[]>("quickActions", [
      "Explain this file",
      "Write tests",
      "Fix TypeScript errors",
      "Summarize changes",
    ]);

    this.webview.html = getWebviewHtml();
    void this.validateOllamaModel(model, health.ollama.ok);

    this.webview.onDidReceiveMessage(async (msg) => {
      if (!this.controller) return;
      if (msg?.type === "userMessage") {
        const text = String(msg.text || "").trim();
        if (!text) return;
        this.lastUserMessage = text;
        if (text === "/reset") {
          await this.resetConversation();
        } else {
          await appendHistory(this.context, { role: "user", text });
        }
        try {
          await this.controller.handleUserMessage(text);
        } catch (e) {
          await this.postAssistant(`Error: ${e instanceof Error ? e.message : e}`);
        } finally {
          // Guarantees the webview leaves the busy state even for commands that
          // only emit `status` (e.g. /model, /profile, /stop).
          this.webview.postMessage({ type: "done" });
        }
      } else if (msg?.type === "retryLast") {
        if (!this.lastUserMessage || this.lastUserMessage === "/reset") return;
        this.webview.postMessage({ type: "userEcho", text: this.lastUserMessage });
        await appendHistory(this.context, { role: "user", text: this.lastUserMessage });
        try {
          await this.controller.handleUserMessage(this.lastUserMessage);
        } catch (e) {
          await this.postAssistant(`Error: ${e instanceof Error ? e.message : e}`);
        } finally {
          this.webview.postMessage({ type: "done" });
        }
      } else if (msg?.type === "stopAgent") {
        this.controller.stop();
        this.webview.postMessage({
          type: "status",
          text: "Stop requested — will halt after current step.",
        });
        // Unlock the UI immediately; the loop exits on the next await checkpoint.
        this.webview.postMessage({ type: "done" });
      } else if (msg?.type === "switchProfile") {
        const id = String(msg.profileId || "").trim();
        if (id) {
          await cfg.update("activeClaudeProfile", id, vscode.ConfigurationTarget.Global);
          this.webview.postMessage({ type: "activeProfile", profileId: id });
        }
      } else if (msg?.type === "refreshHealth") {
        await this.pushHealth();
      } else if (msg?.type === "patchDecision") {
        const choice = msg.choice === "Apply" ? "Apply" : "Cancel";
        this.controller.resolvePatchDecision(choice);
      } else if (msg?.type === "captureTerminal") {
        const text = await captureActiveTerminalText(100);
        if (!text) {
          vscode.window.showWarningMessage("Could not capture terminal output.");
          return;
        }
        this.webview.postMessage({ type: "fillInput", text: `Fix this terminal error:\n\n\`\`\`\n${text}\n\`\`\`` });
      } else if (msg?.type === "undoPatch") {
        await this.controller?.undoLastPatch();
      } else if (msg?.type === "restartProxy") {
        startProxyTerminal(this.context);
      } else if (msg?.type === "applyCodeBlock") {
        await this.controller?.applyCodeBlock(String(msg.code || ""));
      } else if (msg?.type === "exportChat") {
        const content = String(msg.content || "");
        const defaultUri = vscode.Uri.joinPath(
          vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(""),
          `claude-chat-${new Date().toISOString().slice(0, 10)}.md`
        );
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { Markdown: ["md"], "All Files": ["*"] },
        });
        if (saveUri) {
          await vscode.workspace.fs.writeFile(saveUri, Buffer.from(content, "utf8"));
          vscode.window.showInformationMessage(`Chat saved to ${path.basename(saveUri.fsPath)}`);
        }
      } else if (msg?.type === "ready") {
        this.webview.postMessage({
          type: "init",
          history: loadHistory(this.context),
          model: getOllamaConfig().model,
          version: this.context.extension.packageJSON.version,
          profiles,
          activeProfile,
          health,
          quickActions,
          contextUsage: this.controller.historyUsage(),
        });
      }
    });

    this.healthTimer = setInterval(() => void this.pushHealth(), 15000);
    this.context.subscriptions.push({
      dispose: () => {
        if (this.healthTimer) clearInterval(this.healthTimer);
      },
    });
  }

  private async resolveProfiles(): Promise<string[]> {
    try {
      const remote = await fetchProfileIds();
      if (remote.length) return remote;
    } catch {
      /* proxy down */
    }
    return vscode.workspace.getConfiguration("claudeBridge").get<string[]>("claudeProfiles", ["default"]);
  }

  private async pushHealth(): Promise<void> {
    const health = await checkHealth();
    this.webview.postMessage({ type: "health", health });
  }

  private async validateOllamaModel(model: string, ollamaUp: boolean): Promise<void> {
    if (!ollamaUp) return;
    try {
      const { baseUrl } = getOllamaConfig();
      const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return;
      const j = (await res.json()) as { models?: { name: string }[] };
      const names = (j.models ?? []).map((m) => m.name);
      const found = names.some((n) => n === model || n.startsWith(`${model}:`));
      if (!found) {
        const action = await vscode.window.showWarningMessage(
          `Ollama model "${model}" is not pulled. Responses will fail.`,
          `Run: ollama pull ${model}`,
          "Dismiss"
        );
        if (action === `Run: ollama pull ${model}`) {
          const term = vscode.window.createTerminal("Ollama pull");
          term.show();
          term.sendText(`ollama pull ${model}`);
        }
      }
    } catch {
      /* ignore */
    }
  }

  private async onUiMessage(msg: UiMessage): Promise<void> {
    if (msg.type === "stream") {
      this.webview.postMessage({ type: "streamChunk", delta: msg.delta });
      return;
    }
    if (msg.type === "streamEnd") {
      this.webview.postMessage({ type: "streamEnd" });
      return;
    }
    if (msg.type === "patchPreview") {
      this.webview.postMessage({ type: "patchPreview", notes: msg.notes, diffs: msg.diffs });
      return;
    }
    if (msg.type === "contextUsage") {
      this.webview.postMessage({ type: "contextUsage", used: msg.used, budget: msg.budget });
      return;
    }
    if (msg.type === "sessionExpired") {
      this.webview.postMessage({
        type: "status",
        text: `Claude session expired (${msg.profileId}) — log in in Playwright if prompted.`,
      });
      void vscode.window.showWarningMessage(
        `Claude session expired on profile "${msg.profileId}". Log in in the Playwright window if needed — auto-retrying shortly.`
      );
      return;
    }
    if (msg.type === "patchUndoAvailable") {
      this.webview.postMessage({ type: "patchUndoAvailable" });
      return;
    }
    if (msg.type === "assistant") {
      await appendHistory(this.context, { role: "assistant", text: msg.text });
      this.webview.postMessage({ type: "assistant", text: msg.text });
      this.webview.postMessage({ type: "done" });
      return;
    }
    if (msg.type === "status") {
      await appendHistory(this.context, { role: "status", text: msg.text });
      this.webview.postMessage({ type: "status", text: msg.text });
      if (msg.text === "Stopped by user.") {
        this.webview.postMessage({ type: "done" });
      }
    }
  }

  private async postAssistant(text: string): Promise<void> {
    await this.onUiMessage({ type: "assistant", text });
  }

  async onUserMessageFromCommand(text: string): Promise<void> {
    this.lastUserMessage = text;
    await appendHistory(this.context, { role: "user", text });
    this.webview.postMessage({ type: "userEcho", text });
    if (this.controller) {
      await this.controller.handleUserMessage(text);
    }
  }

  async resetConversation(): Promise<void> {
    await clearHistory(this.context);
    this.controller?.resetAgentHistory();
    try {
      await resetClaudeBrowser();
      this.webview.postMessage({
        type: "status",
        text: "Claude browser chat cleared (new thread).",
      });
    } catch (e) {
      this.webview.postMessage({
        type: "status",
        text: `Could not reset Claude browser: ${e}`,
      });
    }
    this.webview.postMessage({ type: "clear" });
    this.webview.postMessage({
      type: "contextUsage",
      used: 0,
      budget: this.controller?.historyUsage().budget ?? 12000,
    });
  }
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  private host?: ChatHost;

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    webviewView.webview.options = { enableScripts: true };
    this.host = new ChatHost(this.context, webviewView.webview);
    void this.host.activate();
    webviewView.onDidDispose(() => {
      this.host = undefined;
    });
  }

  getHost(): ChatHost | undefined {
    return this.host;
  }
}

export async function runOnboarding(context: vscode.ExtensionContext): Promise<void> {
  const done = context.globalState.get<boolean>("claudeBridge.onboardingDone", false);
  if (done) return;

  const pick = await vscode.window.showInformationMessage(
    "Claude Bridge: need Ollama (qwen2.5-coder:3b recommended) + the Claude proxy. First-time install? Run Setup.bat in the Proxy bridge folder.",
    "Start proxy terminal",
    "Open chat",
    "Later"
  );
  if (pick === "Start proxy terminal") {
    await vscode.commands.executeCommand("claudeBridge.startProxy");
  } else if (pick === "Open chat") {
    await vscode.commands.executeCommand("claudeBridge.openChat");
  }
  if (pick) {
    await context.globalState.update("claudeBridge.onboardingDone", true);
  }
}

export async function addClaudeAccount(): Promise<void> {
  const id = await vscode.window.showInputBox({
    prompt: "Profile id (e.g. work, personal)",
    value: "personal",
  });
  if (!id?.trim()) return;
  await initClaudeProfile(id.trim());
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  const profiles = cfg.get<string[]>("claudeProfiles", ["default"]);
  if (!profiles.includes(id.trim())) {
    await cfg.update("claudeProfiles", [...profiles, id.trim()], vscode.ConfigurationTarget.Global);
  }
  await cfg.update("activeClaudeProfile", id.trim(), vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(
    `Profile ${id} initialized. Log in in the Playwright browser, then chat.`
  );
}
