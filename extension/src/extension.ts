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

const FN_RE =
  /^\s*(export\s+)?(default\s+)?(async\s+)?(function\s+\w+|class\s+\w+|const\s+\w+\s*=\s*(async\s+)?(?:function|\()|\bdef\s+\w+)/;

const MAX_LENSES_PER_FILE = 50;

class ClaudeCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChange.event;
  private readonly _disposables: vscode.Disposable[] = [];

  constructor() {
    // Re-evaluate when the setting is toggled so lenses appear/disappear at once.
    this._disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("claudeBridge.enableCodeLens")) this._onDidChange.fire();
      })
    );
  }

  dispose(): void {
    this._onDidChange.dispose();
    for (const d of this._disposables) d.dispose();
    this._disposables.length = 0;
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const enabled = vscode.workspace
      .getConfiguration("claudeBridge")
      .get<boolean>("enableCodeLens", true);
    if (!enabled) return [];

    const folder = vscode.workspace.workspaceFolders?.[0];
    const rel = folder
      ? path.relative(folder.uri.fsPath, document.uri.fsPath).replace(/\\/g, "/")
      : document.uri.fsPath;

    const lenses: vscode.CodeLens[] = [];
    for (let i = 0; i < document.lineCount && lenses.length < MAX_LENSES_PER_FILE; i++) {
      const line = document.lineAt(i).text;
      if (line.length > 200) continue; // minified / generated line
      if (!FN_RE.test(line)) continue;
      lenses.push(
        new vscode.CodeLens(new vscode.Range(i, 0, i, 0), {
          title: "⬡ Ask Claude",
          command: "claudeBridge.askAboutFunction",
          arguments: [rel, i + 1, line.trim()],
        })
      );
    }
    return lenses;
  }
}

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
    vscode.commands.registerCommand(
      "claudeBridge.askAboutFunction",
      async (rel?: string, line?: number, signature?: string) => {
        // Invoked from a CodeLens with args, or from the Command Palette with
        // none — in that case fall back to the symbol under the cursor.
        if (!rel || !line) {
          const editor = vscode.window.activeTextEditor;
          if (!editor) {
            vscode.window.showWarningMessage("Open a file and place the cursor on a function first.");
            return;
          }
          const folder = vscode.workspace.workspaceFolders?.[0];
          rel = folder
            ? path.relative(folder.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, "/")
            : editor.document.fileName;
          line = editor.selection.active.line + 1;
          signature = editor.document.lineAt(editor.selection.active.line).text.trim();
        }
        await openAndSend(
          `In \`${rel}\` at line ${line}: \`${signature ?? ""}\`\n\n` +
          `Explain what this does and suggest any improvements.`
        );
      }
    )
  );

  const codeLensProvider = new ClaudeCodeLensProvider();
  context.subscriptions.push(codeLensProvider);
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider(
      [
        { scheme: "file", language: "typescript" },
        { scheme: "file", language: "javascript" },
        { scheme: "file", language: "typescriptreact" },
        { scheme: "file", language: "javascriptreact" },
        { scheme: "file", language: "python" },
      ],
      codeLensProvider
    )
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
