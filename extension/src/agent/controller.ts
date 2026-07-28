import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { getOllamaConfig, ollamaChatStream } from "./ollama";
import {
  AGENT_SYSTEM_PROMPT,
  AgentStep,
  CONTEXT_CHAR_BUDGET,
  PatchChange,
  parseAgentStep,
} from "./schema";
import { findSymbols, formatSymbolHits } from "../symbols";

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
  | { type: "status"; text: string }
  | { type: "stream"; delta: string }
  | { type: "streamEnd" }
  | {
      type: "patchPreview";
      notes?: string;
      diffs: { path: string; diff: string }[];
    }
  | { type: "contextUsage"; used: number; budget: number }
  | { type: "sessionExpired"; profileId: string };

export class AgentController {
  private ollamaHistory: { role: string; content: string }[] = [];
  private profileIndex = 0;
  private activeModel: string;
  private _stopRequested = false;
  private _patchWaiter: ((choice: "Apply" | "Cancel") => void) | undefined;

  constructor(private readonly post: (msg: UiMessage) => void) {
    this.activeModel = getOllamaConfig().model;
  }

  /** Resolve an in-chat patch preview decision. */
  resolvePatchDecision(choice: "Apply" | "Cancel"): void {
    this._patchWaiter?.(choice);
    this._patchWaiter = undefined;
  }

  historyUsage(): { used: number; budget: number } {
    const used = this.ollamaHistory.reduce((s, m) => s + m.content.length, 0);
    return { used, budget: CONTEXT_CHAR_BUDGET };
  }

  private emitContextUsage(): void {
    this.post({ type: "contextUsage", ...this.historyUsage() });
  }

  /** Request the agent loop to stop after the current step completes. */
  stop(): void {
    this._stopRequested = true;
  }

  resetAgentHistory(): void {
    this.ollamaHistory = [];
  }

  /**
   * Keep history within a char budget so small local models don't overflow their
   * context window. Always preserves the system prompt (index 0).
   * Drops oldest non-system messages first; always keeps at least 2 recent messages.
   */
  private pruneHistory(): void {
    const CHAR_LIMIT = CONTEXT_CHAR_BUDGET;
    const MSG_LIMIT = 20;
    if (this.ollamaHistory.length <= 1) return;
    const sys = this.ollamaHistory[0];
    let tail = this.ollamaHistory.slice(1);
    if (tail.length > MSG_LIMIT) tail = tail.slice(-MSG_LIMIT);
    while (tail.length > 2) {
      const chars = sys.content.length + tail.reduce((s, m) => s + m.content.length, 0);
      if (chars <= CHAR_LIMIT) break;
      tail = tail.slice(1);
    }
    this.ollamaHistory = [sys, ...tail];
  }

  private async streamAnswer(text: string): Promise<void> {
    // Prefer real streamed presentation: emit as one stream then finalize.
    // (Ollama JSON step already completed; this is the user-facing answer.)
    const size = 24;
    for (let i = 0; i < text.length; i += size) {
      if (this._stopRequested) break;
      this.post({ type: "stream", delta: text.slice(i, i + size) });
      await new Promise((r) => setTimeout(r, 4));
    }
    this.post({ type: "streamEnd" });
    this.post({ type: "assistant", text });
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

  private workspaceLabel(): string {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return "unknown workspace";
    return `${folder.name} — ${folder.uri.fsPath}`;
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
      const truncated = text.length > 30000;
      chunks.push(
        `--- ${rel} ---\n${text.slice(0, 30000)}${truncated ? "\n[... TRUNCATED — file continues beyond 30 000 chars ...]" : ""}`
      );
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
          const relPath = path.relative(root, fullPath).replace(/\\/g, "/");
          if (globRe && !globRe.test(ent.name) && !globRe.test(relPath)) continue;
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
    this.pruneHistory();
    const content = extra ? `${userText}\n\n${extra}` : userText;
    this.ollamaHistory.push({ role: "user", content });
    this.emitContextUsage();
    let lastErr = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this._stopRequested) throw new Error("Stopped by user");
      let raw = "";
      let lastStatus = 0;
      try {
        for await (const delta of ollamaChatStream(baseUrl, this.activeModel, this.ollamaHistory)) {
          if (this._stopRequested) break;
          raw += delta;
          if (raw.length - lastStatus >= 240) {
            lastStatus = raw.length;
            this.post({
              type: "status",
              text: `Ollama generating… (${raw.length} chars)`,
            });
          }
        }
      } catch (e) {
        lastErr = String(e);
        continue;
      }
      this.ollamaHistory.push({ role: "assistant", content: raw });
      this.emitContextUsage();
      try {
        return parseAgentStep(raw);
      } catch (e) {
        lastErr = String(e);
        this.ollamaHistory.push({
          role: "user",
          content:
            'Invalid. Reply with ONLY JSON like: {"step_type":"list_dir","dir":"."} or {"step_type":"answer","text":"..."} or {"step_type":"request_context","paths":["README.md"]}',
        });
      }
    }
    this.post({
      type: "status",
      text: "Ollama ignored agent JSON — listing workspace root and continuing…",
    });
    return this.fallbackStep();
  }

  /** Last resort when the model won't follow schema — still make progress. */
  private fallbackStep(): AgentStep {
    return { step_type: "list_dir", dir: "." };
  }

  private async callClaudeWithRotation(prompt: string): Promise<string> {
    const cfg = vscode.workspace.getConfiguration("claudeBridge");
    const active = cfg.get<string>("activeClaudeProfile", "default");
    const { profiles, claudeStream } = await import("./claude").then((m) => ({
      profiles: m.getClaudeConfig().profiles,
      claudeStream: m.claudeStream,
    }));
    const ordered = [...new Set([active, ...profiles])];
    const start = this.profileIndex % Math.max(ordered.length, 1);

    for (let i = 0; i < ordered.length; i++) {
      const profileId = ordered[(start + i) % ordered.length];
      let sessionRetries = 0;

      while (true) {
        if (this._stopRequested) throw new Error("Stopped by user");
        this.post({ type: "status", text: `Calling Claude (profile: ${profileId})…` });
        try {
          let full = "";
          for await (const delta of claudeStream(prompt, profileId)) {
            if (this._stopRequested) break;
            this.post({ type: "stream", delta });
            full += delta;
          }
          if (isSessionExpiredText(full)) {
            throw Object.assign(new Error(full || "Claude session expired"), {
              status: 503,
              code: "session_expired",
            });
          }
          this.post({ type: "streamEnd" });
          this.profileIndex = (start + i + 1) % ordered.length;
          return full;
        } catch (e: unknown) {
          const status = (e as { status?: number }).status;
          const code = (e as { code?: string }).code;
          const msg = e instanceof Error ? e.message : String(e);
          if (status === 429) {
            this.post({ type: "status", text: `Rate limited on ${profileId}, switching…` });
            break; // next profile
          }
          if (
            (status === 503 || code === "session_expired" || isSessionExpiredText(msg)) &&
            sessionRetries < 1
          ) {
            sessionRetries += 1;
            this.post({ type: "streamEnd" });
            this.post({ type: "sessionExpired", profileId });
            this.post({
              type: "status",
              text: `Claude session expired on ${profileId} — recovering, then retrying…`,
            });
            await sleep(6000);
            continue;
          }
          throw e;
        }
      }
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
    if (trimmed.startsWith("/profile ")) {
      const id = trimmed.slice(9).trim();
      if (id) {
        await vscode.workspace
          .getConfiguration("claudeBridge")
          .update("activeClaudeProfile", id, vscode.ConfigurationTarget.Global);
        this.post({ type: "status", text: `Active Claude profile: ${id}` });
      }
      return;
    }
    if (trimmed === "/status") {
      const health = await import("../health").then((m) => m.checkHealth());
      const lines = [
        `Proxy: ${health.proxy.ready ? "ready" : health.proxy.ok ? "up" : "down"} (${health.proxy.detail})`,
        `Ollama: ${health.ollama.ok ? "ok" : "down"} (${health.ollama.detail})`,
        `Model: ${this.activeModel}`,
      ];
      await this.streamAnswer(lines.join("\n"));
      return;
    }
    if (trimmed === "/reset") {
      this.resetAgentHistory();
      await this.streamAnswer("Agent conversation reset.");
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

      for (let depth = 0; depth < 15; depth++) {
        if (this._stopRequested) {
          this.post({ type: "status", text: "Stopped by user." });
          return;
        }

        if (step.step_type === "answer") {
          await this.streamAnswer(step.text);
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

        if (step.step_type === "find_symbol") {
          this.post({ type: "status", text: `Looking up symbol "${step.query}"…` });
          const hits = findSymbols(step.query);
          step = await this.askOllama("Here are the symbol matches.", formatSymbolHits(hits));
          continue;
        }

        if (step.step_type === "request_claude") {
          let paths = step.contextPaths ? [...step.contextPaths] : [];
          if (!paths.length && fs.existsSync(this.safePath("README.md"))) {
            paths = ["README.md"];
          }
          let packed =
            `[VS Code workspace]\n${this.workspaceLabel()}\n` +
            `(Claude browser keeps this thread until /reset — continue prior context when relevant.)\n\n` +
            step.claudePrompt;
          if (paths.length) {
            this.post({ type: "status", text: `Reading context for Claude (${paths.length} file(s))…` });
            packed += "\n\n" + (await this.readContext(paths));
          }
          const claudeText = await this.callClaudeWithRotation(packed);
          step = await this.askOllama(
            "Claude responded. Summarize for the user or emit apply_patch if code changes are needed.",
            claudeText
          );
          continue;
        }

        if (step.step_type === "apply_patch") {
          const patchStep = step;
          const preview = patchStep.changes
            .map((c) => {
              if (c.hunks) {
                return `• ${c.path} (${c.hunks.length} hunk${c.hunks.length !== 1 ? "s" : ""})`;
              }
              return `• ${c.path} (full replace)`;
            })
            .join("\n");

          const diffs = patchStep.changes.map((c) => ({
            path: c.path,
            diff: this.buildChangeDiff(c),
          }));
          this.post({ type: "patchPreview", notes: patchStep.notes, diffs });

          const choice = await new Promise<"Apply" | "Cancel">((resolve) => {
            this._patchWaiter = resolve;
            void vscode.window
              .showInformationMessage(
                `Apply ${patchStep.changes.length} file change(s)?${patchStep.notes ? `\n${patchStep.notes}` : ""}\n\n${preview}`,
                { modal: true },
                "Apply",
                "Cancel"
              )
              .then((c) => {
                if (this._patchWaiter) {
                  resolve(c === "Apply" ? "Apply" : "Cancel");
                  this._patchWaiter = undefined;
                }
              });
          });

          if (choice === "Apply") {
            await this.applyChanges(patchStep.changes);
            this.post({
              type: "assistant",
              text: patchStep.notes || `Applied changes to:\n${preview}`,
            });
          } else {
            this.post({ type: "assistant", text: "Patch not applied." });
          }
          return;
        }
      }

      this.post({ type: "assistant", text: "Agent loop limit reached without a final answer." });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.post({ type: "assistant", text: `Error: ${msg}` });
    } finally {
      this._stopRequested = false;
    }
  }

  private buildChangeDiff(ch: PatchChange): string {
    try {
      const full = this.safePath(ch.path);
      const oldText = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
      let newText = oldText;
      if (ch.newContent !== undefined) {
        newText = ch.newContent;
      } else if (ch.hunks?.length) {
        const lines = oldText.split("\n");
        const sorted = [...ch.hunks].sort((a, b) => b.startLine - a.startLine);
        for (const h of sorted) {
          const start = Math.max(0, h.startLine - 1);
          const end = Math.min(lines.length, h.endLine);
          lines.splice(start, end - start, ...h.newLines);
        }
        newText = lines.join("\n");
      }
      return unifiedDiff(ch.path, oldText, newText);
    } catch (e) {
      return `(could not build diff: ${e})`;
    }
  }
}

function unifiedDiff(file: string, oldText: string, newText: string): string {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const lines: string[] = [`--- a/${file}`, `+++ b/${file}`];
  const max = Math.max(a.length, b.length);
  let i = 0;
  while (i < max) {
    if (a[i] === b[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < max && a[i] !== b[i]) i++;
    lines.push(`@@ -${start + 1} +${start + 1} @@`);
    for (let j = start; j < i; j++) {
      if (j < a.length) lines.push(`-${a[j]}`);
      if (j < b.length) lines.push(`+${b[j]}`);
    }
  }
  if (lines.length === 2) lines.push("@@ (no line changes detected) @@");
  return lines.slice(0, 400).join("\n");
}

function isSessionExpiredText(text: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes("session expired") ||
    t.includes("re-initializing claude") ||
    t.includes("chat input not found")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
