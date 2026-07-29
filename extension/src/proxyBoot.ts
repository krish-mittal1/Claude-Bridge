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
    if (fs.existsSync(path.join(candidate, "app.py"))) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Find the venv Python executable under a repo root.
 * Respects the user-configured claudeBridge.proxyPythonPath if set and valid,
 * otherwise auto-detects based on platform so macOS/Linux work without config.
 */
function resolveVenvPython(root: string): string {
  const cfg = vscode.workspace.getConfiguration("claudeBridge");
  const configured = cfg.get<string>("proxyPythonPath", "").trim();

  if (configured) {
    const abs = path.isAbsolute(configured) ? configured : path.join(root, configured);
    if (fs.existsSync(abs)) return abs;
  }

  // Auto-detect: prefer the venv that setup scripts create
  const candidates =
    process.platform === "win32"
      ? [
          "venv311\\Scripts\\python.exe",
          "venv\\Scripts\\python.exe",
          ".venv\\Scripts\\python.exe",
        ]
      : [
          "venv311/bin/python",
          "venv311/bin/python3",
          "venv/bin/python",
          "venv/bin/python3",
          ".venv/bin/python",
        ];

  for (const rel of candidates) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) return abs;
  }

  return process.platform === "win32" ? "python" : "python3";
}

export async function startProxyTerminal(_context?: vscode.ExtensionContext): Promise<void> {
  const root = resolveProxyRepoRoot();
  if (!root) {
    vscode.window.showErrorMessage(
      "Set claudeBridge.proxyRepoPath to your Proxy bridge folder (contains app.py + venv311)."
    );
    return;
  }
  const python = resolveVenvPython(root);
  const term = vscode.window.createTerminal({ name: "Claude Proxy", cwd: root });
  term.show();
  if (process.platform === "win32") {
    term.sendText(`& "${python}" app.py`);
  } else {
    term.sendText(`"${python}" app.py`);
  }
}

/** Run the platform-appropriate setup script in a terminal. */
export async function runOneClickSetup(): Promise<void> {
  const root = resolveProxyRepoRoot();
  if (!root) {
    vscode.window.showErrorMessage(
      "Set claudeBridge.proxyRepoPath to your Proxy bridge folder (contains Setup.bat / app.py)."
    );
    return;
  }
  const term = vscode.window.createTerminal({ name: "Claude Bridge Setup", cwd: root });
  term.show();

  if (process.platform === "win32") {
    const setupPs1 = path.join(root, "scripts", "setup_windows.ps1");
    if (!fs.existsSync(setupPs1)) {
      vscode.window.showErrorMessage(`Setup script not found: ${setupPs1}`);
      return;
    }
    term.sendText(`powershell -NoProfile -ExecutionPolicy Bypass -File "${setupPs1}"`);
  } else {
    const setupSh = path.join(root, "scripts", "setup.sh");
    if (!fs.existsSync(setupSh)) {
      vscode.window.showErrorMessage(`Setup script not found: ${setupSh}`);
      return;
    }
    term.sendText(`bash "${setupSh}"`);
  }

  vscode.window.showInformationMessage(
    "Running one-click setup in the terminal. Pulling qwen2.5-coder:7b may take several minutes."
  );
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
