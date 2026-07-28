import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { checkHealth } from "./health";

/** Resolve the Proxy bridge repo root for starting app.py from any workspace. */
export function resolveProxyRepoRoot(): string | undefined {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  const configured = cfg.get<string>("proxyRepoPath", "").trim();
  if (configured && fs.existsSync(configured)) {
    return configured;
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const f of folders) {
    const candidate = f.uri.fsPath;
    if (fs.existsSync(path.join(candidate, "app.py")) && fs.existsSync(path.join(candidate, "venv311"))) {
      return candidate;
    }
  }
  return undefined;
}

export async function startProxyTerminal(_context?: vscode.ExtensionContext): Promise<void> {
  const root = resolveProxyRepoRoot();
  if (!root) {
    vscode.window.showErrorMessage(
      "Set claudeBridge.proxyRepoPath to your Proxy bridge folder (contains app.py + venv311)."
    );
    return;
  }
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  const pythonRel = cfg.get<string>("proxyPythonPath", "venv311/Scripts/python.exe");
  const python = path.isAbsolute(pythonRel) ? pythonRel : path.join(root, pythonRel);
  const term = vscode.window.createTerminal({ name: "Claude Proxy", cwd: root });
  term.show();
  term.sendText(`& "${python}" app.py`);
}

/** If proxy is down and autoStartProxy is on, spawn it once per window session. */
export async function maybeAutoStartProxy(context: vscode.ExtensionContext): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  if (!cfg.get<boolean>("autoStartProxy", true)) return;
  try {
    const health = await checkHealth();
    if (health.proxy.ok) return;
  } catch {
    /* down */
  }
  const key = "claudeBridge.proxyAutoStartedSession";
  if (context.workspaceState.get<boolean>(key, false)) return;
  await startProxyTerminal(context);
  await context.workspaceState.update(key, true);
  vscode.window.showInformationMessage(
    "Claude Bridge: starting proxy in a terminal. Log in in Playwright if prompted."
  );
}

export async function captureActiveTerminalText(maxLines = 80): Promise<string> {
  const before = await vscode.env.clipboard.readText();
  try {
    await vscode.commands.executeCommand("workbench.action.terminal.selectAll");
    await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
    await vscode.commands.executeCommand("workbench.action.terminal.clearSelection");
    const text = await vscode.env.clipboard.readText();
    await vscode.env.clipboard.writeText(before);
    const lines = text.split(/\r?\n/);
    return lines.slice(-maxLines).join("\n").trim();
  } catch {
    try {
      await vscode.env.clipboard.writeText(before);
    } catch {
      /* ignore */
    }
    return "";
  }
}
