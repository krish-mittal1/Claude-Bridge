import * as path from "path";
import * as vscode from "vscode";
import {
  ChatViewProvider,
  runOnboarding,
  startProxyTerminal,
  addClaudeAccount,
} from "./chatHost";
import { maybeAutoStartProxy, captureActiveTerminalText, runOneClickSetup } from "./proxyBoot";

let chatProvider: ChatViewProvider | undefined;

async function openAndSend(text: string): Promise<void> {
  await vscode.commands.executeCommand("workbench.view.extension.claudeBridge");
  await vscode.commands.executeCommand("claudeBridge.chatView.focus");
  // Give the webview a tick to resolve if it was closed
  await new Promise((r) => setTimeout(r, 150));
  const host = chatProvider?.getHost();
  if (host) {
    await host.onUserMessageFromCommand(text.trim());
  } else {
    vscode.window.showWarningMessage("Claude Bridge chat panel failed to open.");
  }
}

export function activate(context: vscode.ExtensionContext): void {
  chatProvider = new ChatViewProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("claudeBridge.chatView", chatProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.openChat", async () => {
      await vscode.commands.executeCommand("workbench.view.extension.claudeBridge");
      await vscode.commands.executeCommand("claudeBridge.chatView.focus");
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.startProxy", () => startProxyTerminal(context))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.runSetup", () => runOneClickSetup())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.addClaudeAccount", () => addClaudeAccount())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.sendToChat", async () => {
      const editor = vscode.window.activeTextEditor;
      const selection = editor?.document.getText(editor.selection) ?? "";
      let text = selection.trim();
      if (!text) {
        text =
          (await vscode.window.showInputBox({
            prompt: "Message to send to Claude Bridge",
            placeHolder: "Ask Claude something…",
          })) ?? "";
      } else if (editor) {
        const folder = vscode.workspace.workspaceFolders?.[0];
        const rel = folder
          ? path.relative(folder.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, "/")
          : editor.document.fileName;
        text = `Regarding \`${rel}\`:\n\n\`\`\`\n${text}\n\`\`\``;
      }
      if (!text.trim()) return;
      await openAndSend(text.trim());
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.sendToChatPath", async (text: string) => {
      if (typeof text === "string" && text.trim()) {
        await openAndSend(text.trim());
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.askAboutFile", async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) {
        vscode.window.showWarningMessage("No file selected.");
        return;
      }
      const folder = vscode.workspace.workspaceFolders?.[0];
      const rel = folder
        ? path.relative(folder.uri.fsPath, target.fsPath).replace(/\\/g, "/")
        : target.fsPath;
      await openAndSend(
        `Read \`${rel}\` and explain what it does, then list any risks or bugs.`
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeBridge.captureTerminal", async () => {
      const text = await captureActiveTerminalText(100);
      if (!text) {
        vscode.window.showWarningMessage("Could not capture terminal output.");
        return;
      }
      await openAndSend(`Fix this terminal error:\n\n\`\`\`\n${text}\n\`\`\``);
    })
  );

  void runOnboarding(context);
  void maybeAutoStartProxy(context);

  // Auto-reset agent + Claude thread when the primary workspace folder changes
  let lastFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      const next = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
      if (!next || next === lastFolder) return;
      lastFolder = next;
      const host = chatProvider?.getHost();
      if (!host) return;
      await host.resetConversation();
      const name = path.basename(next);
      vscode.window.showInformationMessage(
        `Claude Bridge: reset chat for new folder "${name}" so Claude doesn't reuse the old project context.`
      );
    })
  );
}

export function deactivate(): void {
  chatProvider = undefined;
}
