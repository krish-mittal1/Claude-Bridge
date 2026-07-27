import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { claudeCompletion } from "./claude";
import { getOllamaConfig, ollamaChat } from "./ollama";
import { AGENT_SYSTEM_PROMPT, AgentStep, parseAgentStep } from "./schema";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "venv",
  "venv311",
  ".venv",
  "__pycache__",
  "out",
  "dist",
  ".next",
  ".nuxt",
]);

const SEARCHABLE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".py", ".json", ".md", ".txt",
  ".css", ".scss", ".html", ".yaml", ".yml", ".toml", ".ini",
  ".env", ".sh", ".bash", ".rs", ".go", ".java", ".c", ".cpp",
  ".h", ".cs", ".rb", ".php", ".swift",
]);

export type UiMessage =
  | { type: "assistant"; text: string }
  | { type: "status"; text: string };

export class AgentController {
  private ollamaHistory: { role: string; content: string }[] = [];
  private profileIndex = 0;
  private activeModel: string;
  private _stopRequested = false;

  constructor(private readonly post: (msg: UiMessage) => void) {
    this.activeModel = getOllamaConfig().model;
  }

  /** Request the agent loop to stop after the current step completes. */
  stop(): void {
    this._stopRequested = true;
  }

  setModel(name: string): void {
    this.activeModel = name.trim();
    this.post({ type: "status", text: `Ollama model set to ${this.activeModel}` });
  }

  private workspaceRoot(): string {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      throw new Error("Open a workspace folder first");
    }
    return folder.uri.fsPath;
  }

  private safePath(rel: string): string {
    const root = path.resolve(this.workspaceRoot());
    const full = path.resolve(root, rel);
    if (!full.startsWith(root + path.sep) && full !== root) {
      throw new Error(`Path escapes workspace: ${rel}`);
    }
    return full;
  }

  async readContext(paths: string[]): Promise<string> {
    const chunks: string[] = [];
    for (const rel of paths) {
      const full = this.safePath(rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        chunks.push(`--- ${rel} (missing) ---`);
        continue;
      }
      const text = fs.readFileSync(full, "utf8");
      chunks.push(`--- ${rel} ---\n${text.slice(0, 30000)}`);
    }
    return chunks.join("\n\n");
  }

  private listDirSummary(relDir = "."): string {
    const root = this.workspaceRoot();
    const target = path.resolve(root, relDir);
    if (!target.startsWith(root)) {
      return "(path escapes workspace)";
    }
    if (!fs.existsSync(target)) {
      return `(directory not found: ${relDir})`;
    }
    const names: string[] = [];
    for (const ent of fs.readdirSync(target, { withFileTypes: true })) {
      if (SKIP_DIRS.has(ent.name)) continue;
      names.push(ent.isDirectory() ? `${ent.name}/` : ent.name);
    }
    return `Contents of ${relDir}:\n` + names.slice(0, 120).join("\n");
  }

  /**
   * Search workspace files for a literal string or regex pattern.
   * Returns at most 100 matching lines in "file:line: content" format.
   */
  private searchWorkspace(query: string, includePattern?: string): string {
    const root = this.workspaceRoot();
    const results: string[] = [];
    let regex: RegExp;
    try {
      regex = new RegExp(query, "gi");
    } catch {
      // Fall back to literal search
      regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    }

    const globRe = includePattern
      ? new RegExp(
          "^" +
            includePattern
              .replace(/\./g, "\\.")
              .replace(/\*/g, ".*")
              .replace(/\?/g, ".") +
            "$"
        )
      : null;

    const walkDir = (dir: string, depth: number) => {
      if (depth > 8 || results.length >= 100) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (results.length >= 100) break;
        if (SKIP_DIRS.has(ent.name)) continue;
        const fullPath = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walkDir(fullPath, depth + 1);
        } else if (ent.isFile()) {
          const ext = path.extname(ent.name).toLowerCase();
          if (!SEARCHABLE_EXTS.has(ext)) continue;
          if (globRe && !globRe.test(ent.name)) continue;
          let content: string;
          try {
            content = fs.readFileSync(fullPath, "utf8");
          } catch {
            continue;
          }
          const lines = content.split("\n");
          for (let i = 0; i < lines.length && results.length < 100; i++) {
            regex.lastIndex = 0;
            if (regex.test(lines[i])) {
              const rel = path.relative(root, fullPath);
              results.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
            }
          }
        }
      }
    };

    walkDir(root, 0);
    return results.length > 0 ? results.join("\n") : "(no matches found)";
  }

  private async askOllama(userText: string, extra?: string): Promise<AgentStep> {
    const { baseUrl } = getOllamaConfig();
    if (this.ollamaHistory.length === 0) {
      this.ollamaHistory.push({ role: "system", content: AGENT_SYSTEM_PROMPT });
    }
    const content = extra ? `${userText}\n\n${extra}` : userText;
    this.ollamaHistory.push({ role: "user", content });
    let lastErr = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await ollamaChat(baseUrl, this.activeModel, this.ollamaHistory);
      this.ollamaHistory.push({ role: "assistant", content: raw });
      try {
        return parseAgentStep(raw);
      } catch (e) {
        lastErr = String(e);
        this.ollamaHistory.push({
          role: "user",
          content: "Invalid JSON. Reply with ONE JSON object matching the schema. No markdown.",
        });
      }
    }
    throw new Error(`Ollama did not return valid agent JSON: ${lastErr}`);
  }

  private async callClaudeWithRotation(prompt: string): Promise<string> {
    const { profiles } = (await import("./claude")).getClaudeConfig();
    const start = this.profileIndex % profiles.length;
    for (let i = 0; i < profiles.length; i++) {
      const profileId = profiles[(start + i) % profiles.length];
      this.post({ type: "status", text: `Calling Claude (profile: ${profileId})…` });
      const result = await claudeCompletion(prompt, profileId);
      if (result.ok) {
        this.profileIndex = (start + i + 1) % profiles.length;
        return result.content;
      }
      if (result.status === 429) {
        this.post({ type: "status", text: `Rate limited on ${profileId}, switching…` });
        continue;
      }
      throw new Error(`Claude error ${result.status}: ${result.body}`);
    }
    throw new Error("All Claude profiles rate-limited or unavailable");
  }

  /**
   * Apply file changes from an apply_patch step.
   * Supports both full-file replacement (newContent) and targeted hunk edits.
   */
  async applyChanges(
    changes: {
      path: string;
      newContent?: string;
      hunks?: { startLine: number; endLine: number; newLines: string[] }[];
    }[]
  ): Promise<void> {
    const edit = new vscode.WorkspaceEdit();

    for (const ch of changes) {
      const full = this.safePath(ch.path);
      const uri = vscode.Uri.file(full);

      // ── Full-file replacement ──────────────────────────────────────────
      if (ch.newContent !== undefined) {
        if (fs.existsSync(full)) {
          const doc = await vscode.workspace.openTextDocument(uri);
          const fullRange = new vscode.Range(
            doc.positionAt(0),
            doc.positionAt(doc.getText().length)
          );
          edit.replace(uri, fullRange, ch.newContent);
        } else {
          edit.createFile(uri, { ignoreIfExists: true });
          edit.insert(uri, new vscode.Position(0, 0), ch.newContent);
        }
        continue;
      }

      // ── Targeted hunk edits ───────────────────────────────────────────
      if (ch.hunks && ch.hunks.length > 0) {
        if (!fs.existsSync(full)) {
          this.post({ type: "status", text: `Skipping hunks for missing file: ${ch.path}` });
          continue;
        }
        const doc = await vscode.workspace.openTextDocument(uri);
        // Apply hunks from bottom to top to avoid line number drift
        const sortedHunks = [...ch.hunks].sort((a, b) => b.startLine - a.startLine);
        for (const hunk of sortedHunks) {
          const startIdx = Math.max(0, hunk.startLine - 1);      // 1-indexed → 0-indexed
          const endIdx = Math.min(doc.lineCount - 1, hunk.endLine - 1);
          const startPos = new vscode.Position(startIdx, 0);
          const endPos = new vscode.Position(endIdx, doc.lineAt(endIdx).text.length);
          edit.replace(uri, new vscode.Range(startPos, endPos), hunk.newLines.join("\n"));
        }
        continue;
      }

      this.post({ type: "status", text: `Skipping change for ${ch.path}: no newContent or hunks` });
    }

    const ok = await vscode.workspace.applyEdit(edit);
    if (!ok) {
      throw new Error("vscode.workspace.applyEdit failed");
    }
  }

  async handleUserMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    this._stopRequested = false;

    // ── Slash commands ─────────────────────────────────────────────────
    if (trimmed.startsWith("/model ")) {
      this.setModel(trimmed.slice(7).trim());
      return;
    }
    if (trimmed === "/status") {
      const health = await import("./claude").then((m) => m.proxyHealth());
      this.post({ type: "assistant", text: `Proxy health: ${health}` });
      return;
    }
    if (trimmed === "/reset") {
      this.ollamaHistory = [];
      this.post({ type: "assistant", text: "Agent conversation reset." });
      return;
    }
    if (trimmed === "/stop") {
      this._stopRequested = true;
      this.post({ type: "status", text: "Stop requested — will halt after current step." });
      return;
    }

    // ── Agent loop ─────────────────────────────────────────────────────
    try {
      const repoHint = `Workspace files (top level):\n${this.listDirSummary(".")}`;
      let step = await this.askOllama(trimmed, repoHint);

      for (let depth = 0; depth < 8; depth++) {
        if (this._stopRequested) {
          this.post({ type: "status", text: "Stopped by user." });
          return;
        }

        if (step.step_type === "answer") {
          this.post({ type: "assistant", text: step.text });
          return;
        }

        if (step.step_type === "request_context") {
          this.post({ type: "status", text: `Reading ${step.paths.length} file(s)…` });
          const ctx = await this.readContext(step.paths);
          step = await this.askOllama("Here is the requested context.", ctx);
          continue;
        }

        if (step.step_type === "search_workspace") {
          this.post({
            type: "status",
            text: `Searching for "${step.query}"${step.includePattern ? ` in ${step.includePattern}` : ""}…`,
          });
          const results = this.searchWorkspace(step.query, step.includePattern);
          step = await this.askOllama("Here are the search results.", results);
          continue;
        }

        if (step.step_type === "list_dir") {
          this.post({ type: "status", text: `Listing directory: ${step.dir}` });
          const listing = this.listDirSummary(step.dir);
          step = await this.askOllama("Here is the directory listing.", listing);
          continue;
        }

        if (step.step_type === "request_claude") {
          let packed = step.claudePrompt;
          if (step.contextPaths?.length) {
            this.post({ type: "status", text: `Reading context for Claude (${step.contextPaths.length} file(s))…` });
            packed += "\n\n" + (await this.readContext(step.contextPaths));
          }
          const claudeText = await this.callClaudeWithRotation(packed);
          step = await this.askOllama(
            "Claude responded. Summarize for the user or emit apply_patch if code changes are needed.",
            claudeText
          );
          continue;
        }

        if (step.step_type === "apply_patch") {
          const preview = step.changes
            .map((c) => {
              if (c.hunks) {
                return `• ${c.path} (${c.hunks.length} hunk${c.hunks.length !== 1 ? "s" : ""})`;
              }
              return `• ${c.path} (full replace)`;
            })
            .join("\n");

          const choice = await vscode.window.showInformationMessage(
            `Apply ${step.changes.length} file change(s)?${step.notes ? `\n${step.notes}` : ""}\n\n${preview}`,
            { modal: true },
            "Apply",
            "Cancel"
          );
          if (choice === "Apply") {
            await this.applyChanges(step.changes);
            this.post({
              type: "assistant",
              text: step.notes || `Applied changes to:\n${preview}`,
            });
          } else {
            this.post({ type: "assistant", text: "Patch not applied." });
          }
          return;
        }
      }

      this.post({ type: "assistant", text: "Agent loop limit reached without a final answer." });
    } catch (e) {
      this.post({ type: "assistant", text: `Error: ${e}` });
    } finally {
      this._stopRequested = false;
    }
  }
}
