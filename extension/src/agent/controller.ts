import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { getOllamaConfig, ollamaChatStream } from "./ollama";
import {
  AGENT_PLANNING_HINT,
  AGENT_SYSTEM_PROMPT,
  AgentStep,
  CONTEXT_CHAR_BUDGET,
  PatchChange,
  parseAgentStep,
} from "./schema";
import { findSymbols, formatSymbolHits } from "../symbols";
import { extractMentionedPaths, wantsActiveFile, needsRouterThinking, extractTopicKeywords } from "./paths";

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

const SENSITIVE_PATTERNS = [
  /\.env$/i, /credentials/i, /\.pem$/i, /\.key$/i, /secret/i,
  /private/i, /id_rsa/i, /id_ed25519/i, /\.p12$/i, /\.pfx$/i, /api[_-]?key/i,
];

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
  | { type: "sessionExpired"; profileId: string }
  | { type: "patchUndoAvailable" };

export class AgentController {
  private ollamaHistory: { role: string; content: string }[] = [];
  /** Recent Claude replies — used to find files Claude asked for. */
  private recentClaudeReplies: string[] = [];
  private profileIndex = 0;
  private activeModel: string;
  private _stopRequested = false;
  private _abort: AbortController | undefined;
  private _patchWaiter: ((choice: "Apply" | "Cancel") => void) | undefined;
  private _lastPatchSnapshot: { path: string; content: string; existed: boolean }[] = [];
  private _loopRunning = false;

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

  /** Request the agent loop to stop immediately (aborts in-flight fetches). */
  stop(): void {
    this._stopRequested = true;
    this._abort?.abort();
    // Unblock any in-chat patch approval wait.
    this._patchWaiter?.("Cancel");
    this._patchWaiter = undefined;
  }

  /** Combine the turn-level abort with a per-call timeout. */
  private signalWithTimeout(timeoutMs: number): AbortSignal {
    if (!this._abort) this._abort = new AbortController();
    const user = this._abort.signal;
    if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.any([user, AbortSignal.timeout(timeoutMs)]);
    }
    return user;
  }

  /** Snapshot file contents before a patch so it can be undone. */
  private snapFiles(changes: { path: string }[]): void {
    this._lastPatchSnapshot = changes.map((ch) => {
      const full = this.safePath(ch.path);
      const existed = fs.existsSync(full);
      return { path: ch.path, content: existed ? fs.readFileSync(full, "utf8") : "", existed };
    });
  }

  /** Restore files to their state before the last applied patch. */
  async undoLastPatch(): Promise<void> {
    const snap = this._lastPatchSnapshot;
    if (!snap.length) {
      this.post({ type: "assistant", text: "Nothing to undo — no patch has been applied this session." });
      return;
    }
    this._lastPatchSnapshot = [];
    const edit = new vscode.WorkspaceEdit();
    for (const { path: rel, content, existed } of snap) {
      const full = this.safePath(rel);
      const uri = vscode.Uri.file(full);
      if (!existed) {
        if (fs.existsSync(full)) edit.deleteFile(uri, { ignoreIfNotExists: true });
      } else if (fs.existsSync(full)) {
        const doc = await vscode.workspace.openTextDocument(uri);
        const range = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
        edit.replace(uri, range, content);
      } else {
        edit.createFile(uri, { contents: Buffer.from(content, "utf8") });
      }
    }
    const ok = await vscode.workspace.applyEdit(edit);
    this.post({
      type: "assistant",
      text: ok
        ? `Undid patch — ${snap.length} file(s) restored to pre-patch state.`
        : "Undo failed — workspace.applyEdit returned false.",
    });
  }

  resetAgentHistory(): void {
    this.ollamaHistory = [];
    this.recentClaudeReplies = [];
  }

  /**
   * When history is getting full, summarize the oldest turns instead of just
   * dropping them — preserves key decisions and file names across long sessions.
   */
  private async maybeSummarizeHistory(): Promise<void> {
    const { used, budget } = this.historyUsage();
    if (used < budget * 0.7 || this.ollamaHistory.length < 7) return;

    const sys = this.ollamaHistory[0];
    const oldest = this.ollamaHistory.slice(1, 5);
    const rest = this.ollamaHistory.slice(5);
    const { baseUrl } = getOllamaConfig();
    let summary = "";
    try {
      // formatJson:false — the agent loop normally pins Ollama to JSON output,
      // but here we want prose. Leaving it on returns a JSON blob as the summary.
      for await (const delta of ollamaChatStream(
        baseUrl,
        this.activeModel,
        [
          {
            role: "user",
            content:
              "Summarize this prior conversation in 3-4 sentences. Keep: file names, key decisions, code snippets discussed, conclusions reached. Be concise.\n\n" +
              oldest.map((m) => `${m.role}: ${m.content.slice(0, 500)}`).join("\n---\n"),
          },
        ],
        { formatJson: false, signal: this.signalWithTimeout(60_000) }
      )) {
        if (this._stopRequested) break;
        summary += delta;
      }
      if (!summary.trim()) return; // nothing usable — let pruneHistory handle it
      this.ollamaHistory = [
        sys,
        { role: "user", content: `[Earlier conversation summary]: ${summary.trim()}` },
        { role: "assistant", content: '{"step_type":"answer","text":"Understood."}' },
        ...rest,
      ];
      this.post({ type: "status", text: "Compressed older context to fit context window" });
    } catch {
      // Summarization failed — fall back to hard prune below
    }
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
    //
    // NOTE: deliberately no `streamEnd` here. `streamEnd` clears the webview's
    // active stream bubble, so emitting it before `assistant` would append a
    // *second* bubble with the same text. The `assistant` message below
    // finalises the live bubble in place.
    const size = 24;
    for (let i = 0; i < text.length; i += size) {
      if (this._stopRequested) break;
      this.post({ type: "stream", delta: text.slice(i, i + size) });
      await new Promise((r) => setTimeout(r, 4));
    }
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
    // Windows paths can differ only by drive-letter case (C:\ vs c:\).
    const rootKey = process.platform === "win32" ? root.toLowerCase() : root;
    const fullKey = process.platform === "win32" ? full.toLowerCase() : full;
    const sep = path.sep;
    if (!fullKey.startsWith(rootKey + sep) && fullKey !== rootKey) {
      throw new Error(`Path escapes workspace: ${rel}`);
    }
    return full;
  }

  async readContext(paths: string[]): Promise<string> {
    // Warn before sending sensitive files to Claude
    const sensitive = paths.filter((p) => SENSITIVE_PATTERNS.some((re) => re.test(p)));
    if (sensitive.length > 0) {
      const pick = await vscode.window.showWarningMessage(
        `About to send potentially sensitive file(s) to Claude:\n${sensitive.join(", ")}`,
        { modal: true },
        "Send anyway",
        "Cancel"
      );
      if (pick !== "Send anyway") {
        throw new Error(`Cancelled — sensitive file not sent: ${sensitive.join(", ")}`);
      }
    }

    // Read all files in parallel
    const chunks = await Promise.all(
      paths.map(async (rel) => {
        const full = this.safePath(rel);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
          return `--- ${rel} (missing) ---`;
        }
        const text = await fs.promises.readFile(full, "utf8");
        const truncated = text.length > 30000;
        return `--- ${rel} ---\n${text.slice(0, 30000)}${truncated ? "\n[... TRUNCATED — file continues beyond 30 000 chars ...]" : ""}`;
      })
    );
    return chunks.join("\n\n");
  }

  private listDirSummary(relDir = ".", maxDepth = 0): string {
    const root = path.resolve(this.workspaceRoot());
    const lines: string[] = [];

    const walk = (dir: string, depth: number) => {
      const target = path.resolve(root, dir);
      // Require a separator: bare startsWith() would let a sibling directory
      // like "<root>-other" pass as if it were inside the workspace.
      if (target !== root && !target.startsWith(root + path.sep)) return;
      if (!fs.existsSync(target)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(target, { withFileTypes: true });
      } catch { return; }

      const sorted = entries
        .filter((e) => !SKIP_DIRS.has(e.name))
        .sort((a, b) => (a.isDirectory() !== b.isDirectory() ? (a.isDirectory() ? -1 : 1) : a.name.localeCompare(b.name)));

      const limit = depth === 0 ? 60 : 30;
      for (const ent of sorted.slice(0, limit)) {
        const indent = "  ".repeat(depth);
        lines.push(indent + (ent.isDirectory() ? `${ent.name}/` : ent.name));
        if (ent.isDirectory() && depth < maxDepth) {
          walk(path.join(dir, ent.name), depth + 1);
        }
      }
      if (sorted.length > limit) lines.push("  ".repeat(depth) + `… (${sorted.length - limit} more)`);
    };

    walk(relDir, 0);
    const header = relDir === "." ? "Project structure:\n" : `Contents of ${relDir}:\n`;
    return header + lines.slice(0, 200).join("\n");
  }

  private activeRelPath(): string {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") return "";
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return "";
    return path.relative(folder.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, "/");
  }

  private activeFileHint(): string {
    const rel = this.activeRelPath();
    if (!rel) return "";
    const editor = vscode.window.activeTextEditor!;
    const line = editor.selection.active.line + 1;
    return `Currently open in editor: ${rel} (cursor at line ${line})`;
  }

  /**
   * Pick workspace files to attach for a fast Claude turn.
   * Prefers paths mentioned in the message (e.g. main.py), then the active
   * editor when asked about "this file", else README for project overview.
   */
  private resolveContextPaths(userText: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (rel: string) => {
      const n = rel.replace(/\\/g, "/");
      const key = n.toLowerCase();
      if (!n || seen.has(key)) return;
      try {
        const full = this.safePath(n);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return;
      } catch {
        return;
      }
      seen.add(key);
      out.push(n);
    };

    for (const mention of extractMentionedPaths(userText)) {
      const hit = this.resolveWorkspaceFile(mention);
      if (hit) add(hit);
    }

    if (wantsActiveFile(userText)) {
      const active = this.activeRelPath();
      if (active) add(active);
    }

    if (out.length) return out.slice(0, 8);

    if (fs.existsSync(this.safePath("README.md"))) return ["README.md"];
    return [];
  }

  /** Resolve a mention to a workspace-relative path (exact, then basename search). */
  private resolveWorkspaceFile(mention: string): string | null {
    const rel = mention.replace(/\\/g, "/");
    try {
      const full = this.safePath(rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return rel;
    } catch {
      /* not a valid relative path */
    }

    const base = path.basename(rel).toLowerCase();
    if (!base || base === "." || base === "..") return null;

    const root = this.workspaceRoot();
    const hits: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 10 || hits.length >= 8) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (hits.length >= 8) break;
        if (SKIP_DIRS.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, depth + 1);
        } else if (ent.isFile() && ent.name.toLowerCase() === base) {
          hits.push(path.relative(root, full).replace(/\\/g, "/"));
        }
      }
    };
    walk(root, 0);
    if (!hits.length) return null;
    // Prefer shorter / shallower paths (e.g. backend/main.py over nested copies)
    hits.sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
    return hits[0];
  }

  /**
   * Pick likely source files. Optional keywords (e.g. websocket) heavily boost matches.
   */
  private gatherLikelySourceFiles(maxFiles = 12, keywords: string[] = []): string[] {
    const root = this.workspaceRoot();
    const SOURCE_EXT = new Set([".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".java"]);
    const scored: { rel: string; score: number; size: number }[] = [];
    const kws = keywords.map((k) => k.toLowerCase()).filter(Boolean);

    const walk = (dir: string, depth: number) => {
      if (depth > 7 || scored.length >= 120) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (SKIP_DIRS.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!SOURCE_EXT.has(ext)) continue;
        if (/^(readme|license|changelog)/i.test(ent.name)) continue;
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          continue;
        }
        if (size <= 0 || size > 100_000) continue;
        const rel = path.relative(root, full).replace(/\\/g, "/");
        const low = rel.toLowerCase();
        let score = 10 - depth;
        if (/(^|\/)(backend|src|app|server|api|core|services|workers|websocket|websockets)\//.test(low)) {
          score += 20;
        }
        if (/(^|\/)(main|app|auth|api|router|server|index|manager|handlers?)\./.test(low)) score += 15;
        for (const kw of kws) {
          if (low.includes(kw)) score += 45;
        }
        if (/(test|spec|__tests__|node_modules)/i.test(low)) score -= 25;
        scored.push({ rel, score, size });
      }
    };
    walk(root, 0);
    scored.sort((a, b) => b.score - a.score || a.size - b.size);

    const out: string[] = [];
    let bytes = 0;
    for (const s of scored) {
      if (out.length >= maxFiles) break;
      if (bytes + s.size > 280_000) continue;
      out.push(s.rel);
      bytes += s.size;
    }
    return out;
  }

  /** Paths Claude previously asked for (from recent replies). */
  private pathsFromRecentClaudeAsks(): string[] {
    const blob = this.recentClaudeReplies.join("\n");
    if (!blob.trim()) return [];
    const out: string[] = [];
    for (const mention of extractMentionedPaths(blob)) {
      const hit = this.resolveWorkspaceFile(mention);
      if (hit) out.push(hit);
    }
    return out;
  }

  private rememberClaudeReply(text: string): void {
    const t = (text || "").trim();
    if (!t) return;
    this.recentClaudeReplies.push(t.slice(0, 12_000));
    if (this.recentClaudeReplies.length > 4) {
      this.recentClaudeReplies = this.recentClaudeReplies.slice(-4);
    }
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

  private async askOllama(
    userText: string,
    extra?: string,
    opts?: { numPredict?: number; thinkMs?: number }
  ): Promise<AgentStep> {
    const { baseUrl } = getOllamaConfig();
    if (this.ollamaHistory.length === 0) {
      this.ollamaHistory.push({ role: "system", content: AGENT_SYSTEM_PROMPT });
    }
    await this.maybeSummarizeHistory(); // compress old turns before hard-pruning
    this.pruneHistory();                // safety net
    const { used, budget } = this.historyUsage();
    if (used > budget * 0.85) {
      this.post({
        type: "status",
        text: `Context ${Math.round((used / budget) * 100)}% full — older messages pruned to fit`,
      });
    }
    const content = extra ? `${userText}\n\n${extra}` : userText;
    this.ollamaHistory.push({ role: "user", content });
    this.emitContextUsage();
    let lastErr = "";
    const numPredict = opts?.numPredict ?? 220;
    const timeoutMs = opts?.thinkMs ?? 60_000;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this._stopRequested) throw new Error("Stopped by user");
      let raw = "";
      let lastStatus = 0;
      try {
        for await (const delta of ollamaChatStream(baseUrl, this.activeModel, this.ollamaHistory, {
          signal: this.signalWithTimeout(timeoutMs),
          numPredict,
          temperature: 0.15,
        })) {
          if (this._stopRequested) break;
          raw += delta;
          if (raw.length - lastStatus >= 160) {
            lastStatus = raw.length;
            this.post({
              type: "status",
              text: `Thinking… (${raw.length} chars)`,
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
        // Roll the malformed reply back out of history. Keeping it (plus a
        // correction turn) on every retry permanently poisons the context with
        // examples of bad output and burns the char budget.
        this.ollamaHistory.pop();
        if (attempt < 2) {
          this.ollamaHistory.push({
            role: "user",
            content:
              'Your last reply was not valid JSON. Reply with ONLY JSON like: {"step_type":"direct_answer","claudePrompt":"...","contextPaths":["backend/main.py"]} or {"step_type":"request_context","paths":["backend/websocket/manager.py"]}',
          });
        }
      }
    }
    if (lastErr) {
      this.post({ type: "status", text: `Ollama JSON parse failed: ${lastErr.slice(0, 120)}` });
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

  /**
   * Call Claude with profile rotation and SSE streaming.
   *
   * @param suppressStreamEnd - When true, do NOT emit streamEnd after streaming
   *   completes. Use this for direct_answer so the streaming bubble stays alive
   *   until we emit the final `assistant` message (which finalises it in-place
   *   instead of creating a duplicate bubble).
   */
  private async callClaudeWithRotation(
    prompt: string,
    { suppressStreamEnd = false }: { suppressStreamEnd?: boolean } = {}
  ): Promise<string> {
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
          for await (const delta of claudeStream(prompt, profileId, {
            signal: this.signalWithTimeout(120_000),
          })) {
            if (this._stopRequested) break;
            this.post({ type: "stream", delta });
            full += delta;
          }
          // A stop mid-stream leaves `full` truncated — never hand that back as
          // a finished answer (it could be fed into apply_patch).
          if (this._stopRequested) {
            this.post({ type: "streamEnd" });
            throw new Error("Stopped by user");
          }
          if (!full.trim()) {
            this.post({ type: "streamEnd" });
            throw new Error("Claude returned an empty reply — press Stop, wait a second, then try again (or /reset).");
          }
          if (isSessionExpiredText(full)) {
            throw Object.assign(new Error(full || "Claude session expired"), {
              status: 503,
              code: "session_expired",
            });
          }
          if (!suppressStreamEnd) {
            this.post({ type: "streamEnd" });
          }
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
          // New file: create it with hunk lines as its content
          const newContent = ch.hunks.flatMap((h) => h.newLines).join("\n");
          edit.createFile(uri, { contents: Buffer.from(newContent, "utf8") });
          continue;
        }
        const doc = await vscode.workspace.openTextDocument(uri);
        const lastIdx = doc.lineCount - 1;
        // Apply hunks from bottom to top to avoid line number drift
        const sortedHunks = [...ch.hunks].sort((a, b) => b.startLine - a.startLine);
        for (const hunk of sortedHunks) {
          // Clamp both ends into the document. A model can emit line numbers
          // past EOF or with start > end; an unclamped Range would silently
          // normalise and clobber the wrong region.
          const startIdx = Math.min(Math.max(0, hunk.startLine - 1), lastIdx);
          const endIdx = Math.min(Math.max(startIdx, hunk.endLine - 1), lastIdx);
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

    if (this._loopRunning) {
      this.post({
        type: "status",
        text: "Still finishing the previous turn — press Stop, or wait a moment.",
      });
      return;
    }

    this._stopRequested = false;
    this._abort = new AbortController();
    this._loopRunning = true;
    try {
      await this._handleUserMessageInner(trimmed);
    } finally {
      this._loopRunning = false;
    }
  }

  private async _handleUserMessageInner(trimmed: string): Promise<void> {
    // ── Slash commands ─────────────────────────────────────────────────
    if (trimmed === "/help") {
      await this.streamAnswer(
        `**Available commands:**\n` +
        `\`/help\` — show this message\n` +
        `\`/reset\` — clear conversation and start fresh\n` +
        `\`/stop\` — interrupt the current agent loop\n` +
        `\`/model <name>\` — switch Ollama model (e.g. \`/model qwen2.5-coder:3b\`)\n` +
        `\`/profile <id>\` — switch Claude account profile\n` +
        `\`/status\` — show proxy, Ollama, and context health\n` +
        `\`/commit\` — generate a commit message from staged changes\n` +
        `\`/fix-errors\` — send all VS Code errors to Claude to fix\n` +
        `\`/export\` — save this chat as a Markdown file`
      );
      return;
    }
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
      const { used, budget } = this.historyUsage();
      const pct = Math.round((used / budget) * 100);
      const cfg = vscode.workspace.getConfiguration("claudeBridge");
      const activeProfile = cfg.get<string>("activeClaudeProfile", "default");
      const lines = [
        `**Proxy:** ${health.proxy.ready ? "ready ✓" : health.proxy.ok ? "up (not logged in)" : "down ✗"} — ${health.proxy.detail}`,
        `**Ollama:** ${health.ollama.ok ? "ok ✓" : "down ✗"} — ${health.ollama.detail}`,
        `**Model:** ${this.activeModel}`,
        `**Claude profile:** ${activeProfile}`,
        `**Context:** ${used.toLocaleString()} / ${budget.toLocaleString()} chars (${pct}%)`,
      ];
      await this.streamAnswer(lines.join("\n"));
      return;
    }
    if (trimmed === "/commit") {
      const root = this.workspaceRoot();
      let staged: string;
      try {
        staged = execFileSync("git", ["diff", "--staged"], {
          cwd: root,
          encoding: "utf8",
          maxBuffer: 200_000,
          timeout: 10_000,
        }).trim();
      } catch (e) {
        await this.streamAnswer(`git error: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (!staged) {
        await this.streamAnswer("No staged changes. Run `git add` first, then `/commit`.");
        return;
      }
      this.post({ type: "status", text: "Asking Claude to write a commit message…" });
      const raw = await this.callClaudeWithRotation(
        `Write a conventional commit message for these staged changes.\n` +
        `Format: <type>(<scope>): <subject>\\n\\n<optional body>\n` +
        `Output only the commit message — no markdown fencing, no explanation.\n\n` +
        staged.slice(0, 8000),
        { suppressStreamEnd: true }
      );
      // Claude often wraps the message in a fence despite instructions.
      const msg = raw.replace(/^\s*```[a-z]*\n?/i, "").replace(/```\s*$/, "").trim();
      this.post({ type: "assistant", text: msg });

      const pick = await vscode.window.showInformationMessage(
        "Commit with this message?",
        "Commit now",
        "Copy",
        "Dismiss"
      );
      if (pick === "Commit now") {
        try {
          execFileSync("git", ["commit", "-m", msg], {
            cwd: root,
            encoding: "utf8",
            timeout: 15_000,
          });
          const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
            cwd: root,
            encoding: "utf8",
            timeout: 5_000,
          }).trim();
          this.post({ type: "status", text: `Committed ${sha}` });
        } catch (e) {
          this.post({
            type: "assistant",
            text: `Commit failed: ${e instanceof Error ? e.message : String(e)}`,
          });
        }
      } else if (pick === "Copy") {
        await vscode.env.clipboard.writeText(msg);
        this.post({ type: "status", text: "Commit message copied to clipboard" });
      }
      return;
    }
    if (trimmed === "/fix-errors" || trimmed === "/errors") {
      const folder = vscode.workspace.workspaceFolders?.[0];
      const lines: string[] = [];
      let fileCount = 0;
      for (const [uri, diags] of vscode.languages.getDiagnostics()) {
        const errors = diags.filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
        if (!errors.length) continue;
        fileCount++;
        const rel = folder
          ? path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, "/")
          : uri.fsPath;
        lines.push(`${rel}:`);
        for (const d of errors) {
          lines.push(`  Line ${d.range.start.line + 1}: ${d.message}`);
        }
      }
      if (!lines.length) {
        await this.streamAnswer("No errors found in the workspace. All good!");
        return;
      }
      this.post({ type: "status", text: `Found errors in ${fileCount} file(s) — sending to agent…` });
      // Inject into the agent loop as a regular message
      return this._runLoop(`Fix all these VS Code errors:\n${lines.join("\n")}`);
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
    return this._runLoop(trimmed);
  }

  private async _runLoop(userText: string): Promise<void> {
    try {
      const trivial = isTrivialChat(userText);
      const cfg = vscode.workspace.getConfiguration("claudeBridge");
      const fastClaude = cfg.get<boolean>("fastClaudeRoute", false);
      const needsThink = needsRouterThinking(userText);
      const wantsEdits = wantsLocalEdits(userText);

      // Fast path only for simple Q&A when explicitly enabled — never for explore/edit.
      if (!trivial && fastClaude && !wantsEdits && !needsThink) {
        const paths = this.resolveContextPaths(userText);
        this.post({
          type: "status",
          text: paths.length
            ? `Reading ${paths.join(", ")} for Claude…`
            : "Sending to Claude…",
        });
        let packed =
          `[VS Code workspace]\n${this.workspaceLabel()}\n\n` +
          `The files below (if any) are already attached from the local workspace. ` +
          `Use them to answer — do not ask the user to paste files. Do not suggest Claude Code.\n\n` +
          userText;
        if (paths.length) {
          packed += "\n\n" + (await this.readContext(paths));
        }
        const claudeText = await this.callClaudeWithRotation(packed, { suppressStreamEnd: true });
        this.rememberClaudeReply(claudeText);
        this.post({ type: "assistant", text: claudeText });
        return;
      }

      // ── Local agent loop (Ollama plans; Claude does heavy work) ─────────
      const keywords = extractTopicKeywords(userText);
      const fileHint = trivial ? "" : this.activeFileHint();
      const deep = !trivial && (needsThink || wantsEdits);
      const maxDepth = deep ? 12 : trivial ? 3 : 8;
      const askOpts = deep
        ? { numPredict: 480, thinkMs: 180_000 }
        : trivial
          ? { numPredict: 80, thinkMs: 45_000 }
          : { numPredict: 280, thinkMs: 90_000 };

      let extra: string;
      if (trivial) {
        extra = "Greeting/chitchat → step_type answer only. One short sentence.";
      } else if (deep) {
        const candidates = this.gatherLikelySourceFiles(18, keywords);
        const asked = this.pathsFromRecentClaudeAsks();
        const mentioned = extractMentionedPaths(userText)
          .map((m) => this.resolveWorkspaceFile(m))
          .filter((p): p is string => Boolean(p));
        const tree = this.listDirSummary(".", 2);
        extra = [
          AGENT_PLANNING_HINT,
          fileHint ? `Active editor:\n${fileHint}` : "",
          mentioned.length ? `Paths mentioned by user:\n${mentioned.join("\n")}` : "",
          asked.length ? `Files Claude recently asked for:\n${asked.join("\n")}` : "",
          `Candidate source files:\n${candidates.join("\n") || "(none)"}`,
          `Project tree:\n${tree}`,
          `Workspace: ${this.workspaceLabel()}`,
        ]
          .filter(Boolean)
          .join("\n\n");
      } else {
        extra = [
          "Plan then act. Prefer direct_answer to Claude with concrete contextPaths.",
          fileHint ? `Active editor:\n${fileHint}` : "",
          `Workspace: ${this.workspaceLabel()}`,
        ]
          .filter(Boolean)
          .join("\n\n");
      }

      this.post({
        type: "status",
        text: trivial ? "Replying…" : deep ? "Agent thinking (planning files)…" : "Agent routing…",
      });
      let step = await this.askOllama(userText, extra, askOpts);
      let exploreCount = 0;

      for (let depth = 0; depth < maxDepth; depth++) {
        if (this._stopRequested) {
          this.post({ type: "status", text: "Stopped by user." });
          return;
        }

        if (step.step_type === "answer") {
          await this.streamAnswer(step.text);
          return;
        }

        if (step.step_type === "request_context") {
          exploreCount++;
          this.post({ type: "status", text: `Reading ${step.paths.length} file(s)…` });
          const ctx = await this.readContext(step.paths);
          const nudge =
            exploreCount >= (deep ? 2 : 3)
              ? "Enough context. Emit direct_answer NOW with concrete contextPaths + a sharp claudePrompt."
              : "Context loaded. Gather more only if needed, else direct_answer to Claude.";
          this.post({ type: "status", text: "Agent deciding next step…" });
          step = await this.askOllama(nudge, ctx.slice(0, 10_000), askOpts);
          continue;
        }

        if (step.step_type === "search_workspace") {
          exploreCount++;
          this.post({
            type: "status",
            text: `Searching for "${step.query}"${step.includePattern ? ` in ${step.includePattern}` : ""}…`,
          });
          const results = this.searchWorkspace(step.query, step.includePattern);
          const nudge =
            exploreCount >= (deep ? 2 : 3)
              ? "Search done. Emit direct_answer with the best matching paths in contextPaths."
              : "Here are the search results. Continue or direct_answer.";
          step = await this.askOllama(nudge, results, askOpts);
          continue;
        }

        if (step.step_type === "list_dir") {
          exploreCount++;
          this.post({ type: "status", text: `Listing directory: ${step.dir}` });
          const listing = this.listDirSummary(step.dir, 1);
          const nudge =
            exploreCount >= (deep ? 2 : 3)
              ? "Listing done. Pick real file paths and emit direct_answer."
              : "Here is the directory listing. Continue or direct_answer.";
          step = await this.askOllama(nudge, listing, askOpts);
          continue;
        }

        if (step.step_type === "find_symbol") {
          exploreCount++;
          this.post({ type: "status", text: `Looking up symbol "${step.query}"…` });
          const hits = findSymbols(step.query);
          step = await this.askOllama(
            exploreCount >= 2
              ? "Symbol lookup done. Emit direct_answer with those file paths."
              : "Here are the symbol matches.",
            formatSymbolHits(hits),
            askOpts
          );
          continue;
        }

        if (step.step_type === "git_diff") {
          exploreCount++;
          const args = safeGitDiffArgs(step.args);
          this.post({ type: "status", text: `Running git diff ${args.join(" ")}…` });
          let diffOutput: string;
          try {
            const root = this.workspaceRoot();
            diffOutput = execFileSync("git", ["diff", ...args], {
              cwd: root,
              encoding: "utf8",
              maxBuffer: 500_000,
              timeout: 10_000,
            }).trim();
            if (!diffOutput) diffOutput = `(no changes found for: git diff ${args.join(" ")})`;
          } catch (e) {
            diffOutput = `git diff failed: ${e instanceof Error ? e.message : String(e)}`;
          }
          step = await this.askOllama(
            "Here is the git diff. Prefer direct_answer summarizing/fixing with relevant paths.",
            diffOutput.slice(0, 20_000),
            askOpts
          );
          continue;
        }

        if (step.step_type === "direct_answer" || step.step_type === "request_claude") {
          const paths = this.enrichClaudePaths(step.contextPaths || [], userText, keywords);
          const prompt =
            step.claudePrompt.trim() ||
            userText;
          let packed =
            `[VS Code workspace]\n${this.workspaceLabel()}\n\n` +
            `Local agent brief (follow this; files are attached):\n${prompt}\n\n` +
            `IMPORTANT: Source files below ARE attached. Do NOT ask the user to paste files. ` +
            `Do NOT suggest Claude Code. If you need more files, name exact repo-relative paths.`;
          if (paths.length) {
            this.post({
              type: "status",
              text: `Sending ${paths.length} file(s) to Claude: ${paths.slice(0, 6).join(", ")}${paths.length > 6 ? "…" : ""}`,
            });
            packed += "\n\n" + (await this.readContext(paths));
          } else {
            this.post({ type: "status", text: "Sending to Claude (no extra files)…" });
          }
          const claudeText = await this.callClaudeWithRotation(packed, { suppressStreamEnd: true });
          this.rememberClaudeReply(claudeText);
          this.post({ type: "assistant", text: claudeText });
          return;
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
            const settle = (c: "Apply" | "Cancel") => {
              if (!this._patchWaiter) return;
              this._patchWaiter = undefined;
              resolve(c);
            };
            this._patchWaiter = settle;
            void vscode.window
              .showInformationMessage(
                `Apply ${patchStep.changes.length} file change(s)?${patchStep.notes ? ` ${patchStep.notes}` : ""}`,
                "Apply",
                "Cancel"
              )
              .then((c) => {
                if (c) settle(c === "Apply" ? "Apply" : "Cancel");
              });
          });

          if (choice === "Apply") {
            this.snapFiles(patchStep.changes);
            await this.applyChanges(patchStep.changes);
            this.post({ type: "patchUndoAvailable" });
            this.post({
              type: "assistant",
              text: patchStep.notes || `Applied changes to:\n${preview}`,
            });
          } else {
            this.post({ type: "assistant", text: "Patch not applied." });
          }
          return;
        }

        this.post({ type: "status", text: `Unknown step — asking agent to recover…` });
        step = await this.askOllama(
          "Previous step was invalid. Emit a valid JSON step (prefer direct_answer).",
          undefined,
          askOpts
        );
      }

      // Loop exhausted without Claude — force a useful handoff
      this.post({ type: "status", text: "Agent loop limit — sending best files to Claude…" });
      const fallbackPaths = this.enrichClaudePaths([], userText, keywords);
      let packed =
        `[VS Code workspace]\n${this.workspaceLabel()}\n\n` +
        `Local agent reached step limit. Please complete the user request.\n\n` +
        `User request:\n${userText}`;
      if (fallbackPaths.length) packed += "\n\n" + (await this.readContext(fallbackPaths));
      const claudeText = await this.callClaudeWithRotation(packed, { suppressStreamEnd: true });
      this.rememberClaudeReply(claudeText);
      this.post({ type: "assistant", text: claudeText });
    } catch (e) {
      if (this._stopRequested || (e instanceof Error && (e.name === "AbortError" || e.message === "Stopped by user"))) {
        this.post({ type: "status", text: "Stopped by user." });
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      this.post({ type: "streamEnd" });
      this.post({ type: "assistant", text: `Error: ${msg}` });
    } finally {
      this._stopRequested = false;
    }
  }

  /** Merge model-picked paths with mentions, Claude asks, and keyword gather. */
  private enrichClaudePaths(
    rawPaths: string[],
    userText: string,
    keywords: string[]
  ): string[] {
    const out: string[] = [];
    const add = (rel: string | null | undefined) => {
      if (!rel) return;
      const n = rel.replace(/\\/g, "/");
      try {
        const full = this.safePath(n);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return;
      } catch {
        return;
      }
      if (!out.map((p) => p.toLowerCase()).includes(n.toLowerCase())) out.push(n);
    };

    for (const p of rawPaths) add(this.resolveWorkspaceFile(p) || p);
    for (const m of extractMentionedPaths(userText)) add(this.resolveWorkspaceFile(m));
    for (const p of this.pathsFromRecentClaudeAsks()) add(p);

    if (out.length < 2) {
      for (const p of this.gatherLikelySourceFiles(10, keywords)) add(p);
    }

    return out
      .filter((p) => !/\/__init__\.py$/i.test(p) || out.length <= 3)
      .slice(0, 14);
  }

  /** Apply a code block from Claude's response to the currently open file. */
  async applyCodeBlock(code: string): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      this.post({ type: "assistant", text: "Open the file you want to apply this code to, then click Apply again." });
      return;
    }
    const folder = vscode.workspace.workspaceFolders?.[0];
    const rel = folder
      ? path.relative(folder.uri.fsPath, editor.document.uri.fsPath).replace(/\\/g, "/")
      : editor.document.uri.fsPath;

    const doc = editor.document;
    const oldContent = doc.getText();
    const hasSelection = !editor.selection.isEmpty;

    // Replacing the whole file with a snippet is the classic way to lose work,
    // so only a real selection applies silently.
    let target: vscode.Range;
    if (hasSelection) {
      target = new vscode.Range(editor.selection.start, editor.selection.end);
    } else {
      const fileLines = doc.lineCount;
      const codeLines = code.split("\n").length;
      const pick = await vscode.window.showWarningMessage(
        `Replace the ENTIRE contents of ${rel} (${fileLines} lines) with this ${codeLines}-line block?`,
        { modal: true },
        "Replace file"
      );
      if (pick !== "Replace file") {
        this.post({
          type: "status",
          text: "Apply cancelled — select the lines to replace, then click Apply.",
        });
        return;
      }
      target = new vscode.Range(doc.positionAt(0), doc.positionAt(oldContent.length));
    }

    // Snapshot for undo
    this._lastPatchSnapshot = [{ path: rel, content: oldContent, existed: true }];

    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, target, code);
    const ok = await vscode.workspace.applyEdit(edit);
    if (ok) {
      this.post({ type: "patchUndoAvailable" });
      this.post({
        type: "status",
        text: hasSelection ? `Replaced selection in ${rel}` : `Replaced ${rel}`,
      });
    } else {
      this.post({ type: "assistant", text: "Failed to apply — vscode.workspace.applyEdit returned false." });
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
          // Mirror the clamping in applyChanges() so the preview is faithful.
          const lastIdx = Math.max(0, lines.length - 1);
          const start = Math.min(Math.max(0, h.startLine - 1), lastIdx);
          const end = Math.min(Math.max(start, h.endLine - 1), lastIdx) + 1;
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

// Myers O(ND) diff — returns the shortest edit script between two line arrays.
function myersDiff(
  a: string[],
  b: string[]
): Array<{ type: "=" | "+" | "-"; text: string }> {
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return b.map((t) => ({ type: "+" as const, text: t }));
  if (b.length === 0) return a.map((t) => ({ type: "-" as const, text: t }));

  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max; // v is indexed as v[k + off]
  const v = new Array<number>(2 * max + 2).fill(0);
  const history: number[][] = [];

  outer: for (let d = 0; d <= max; d++) {
    history.push([...v]);
    for (let k = -d; k <= d; k += 2) {
      // Choose whether to move down (insert) or right (delete)
      let x: number;
      if (k === -d || (k !== d && v[k - 1 + off] < v[k + 1 + off])) {
        x = v[k + 1 + off]; // down: insert from b
      } else {
        x = v[k - 1 + off] + 1; // right: delete from a
      }
      let y = x - k;
      // Extend along the diagonal (equal lines)
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[k + off] = x;
      if (x >= n && y >= m) { break outer; }
    }
  }
  history.push([...v]); // final state after the solution diagonal

  // Backtrack through history to reconstruct the edit script
  const ops: Array<{ type: "=" | "+" | "-"; text: string }> = [];
  let x = n, y = m;

  for (let d = history.length - 2; d >= 0; d--) {
    const vd = history[d];
    const k = x - y;
    // Same decision rule as forward pass
    let prevK: number;
    if (k === -d || (k !== d && vd[k - 1 + off] < vd[k + 1 + off])) {
      prevK = k + 1; // came via insert
    } else {
      prevK = k - 1; // came via delete
    }
    const prevX = vd[prevK + off];
    const prevY = prevX - prevK;

    // Walk back along the snake (equal moves)
    while (x > prevX && y > prevY) {
      x--; y--;
      ops.push({ type: "=", text: a[x] });
    }
    if (d > 0) {
      if (x === prevX) {
        y--;
        ops.push({ type: "+", text: b[y] }); // insert from b
      } else {
        x--;
        ops.push({ type: "-", text: a[x] }); // delete from a
      }
    }
  }
  return ops.reverse();
}

function unifiedDiff(file: string, oldText: string, newText: string): string {
  // Cap input to avoid huge diffs in preview (they'd be truncated anyway)
  const aRaw = oldText === "" ? [] : oldText.split("\n");
  const bRaw = newText === "" ? [] : newText.split("\n");
  const a = aRaw.slice(0, 1500);
  const b = bRaw.slice(0, 1500);

  const ops = myersDiff(a, b);
  const CONTEXT = 3;
  const result: string[] = [`--- a/${file}`, `+++ b/${file}`];

  // Annotate each op with its 1-indexed line numbers in a and b
  type Ann = { type: "=" | "+" | "-"; text: string; aLine: number; bLine: number };
  const ann: Ann[] = [];
  let aLine = 1, bLine = 1;
  for (const op of ops) {
    ann.push({ ...op, aLine, bLine });
    if (op.type !== "+") aLine++;
    if (op.type !== "-") bLine++;
  }

  if (ann.every((o) => o.type === "=")) {
    result.push("@@ (no changes) @@");
    return result.join("\n");
  }

  // Find indices of changed ops and group into hunks separated by >2*CONTEXT equal lines
  const changedIdx = ann.map((o, i) => (o.type !== "=" ? i : -1)).filter((i) => i >= 0);
  const groups: number[][] = [];
  for (const ci of changedIdx) {
    const last = groups[groups.length - 1];
    if (last && ci - last[last.length - 1] <= 2 * CONTEXT) {
      last.push(ci);
    } else {
      groups.push([ci]);
    }
  }

  for (const group of groups) {
    const lo = Math.max(0, group[0] - CONTEXT);
    const hi = Math.min(ann.length - 1, group[group.length - 1] + CONTEXT);
    const slice = ann.slice(lo, hi + 1);

    const aStart = slice[0].aLine;
    const bStart = slice[0].bLine;
    const aCount = slice.filter((o) => o.type !== "+").length;
    const bCount = slice.filter((o) => o.type !== "-").length;

    result.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const op of slice) {
      result.push((op.type === "=" ? " " : op.type) + op.text);
    }
  }

  return result.slice(0, 600).join("\n");
}

/**
 * Validate LLM-supplied `git diff` arguments against an allowlist.
 *
 * Even though we invoke git without a shell, an unconstrained argument list
 * still reaches git itself — flags like `--output=` can write files. Only
 * revision-ish tokens and a few known-safe flags are allowed.
 *
 * If the raw string contains shell metacharacters, refuse the whole payload
 * and fall back to HEAD — otherwise tokens like `rm` look like short branch names.
 */
export function safeGitDiffArgs(raw?: string): string[] {
  const FLAGS = new Set([
    "--staged", "--cached", "--stat", "--name-only", "--name-status",
    "--shortstat", "--numstat", "-w", "--ignore-all-space",
  ]);
  // Revisions: HEAD, HEAD~3, HEAD^, main, a1b2c3d, v1.2.0, feat/x, main...HEAD
  const REV = /^[A-Za-z0-9][A-Za-z0-9._/-]*(\^+|~\d*)?(\.{2,3}[A-Za-z0-9][A-Za-z0-9._/-]*(\^+|~\d*)?)?$/;
  const MAX_REVS = 2; // `git diff A B` is the widest legitimate form
  const SHELL_META = /[;&|$\n\r`()<>]/;

  const trimmed = (raw || "HEAD").trim();
  if (!trimmed) return ["HEAD"];
  // Contaminated input (injection / accidental paste) — don't try to salvage.
  if (SHELL_META.test(trimmed)) return ["HEAD"];

  const parts = trimmed.split(/\s+/).filter(Boolean);
  const flags: string[] = [];
  const revs: string[] = [];
  for (const p of parts) {
    if (FLAGS.has(p)) {
      if (!flags.includes(p)) flags.push(p);
    } else if (p.startsWith("-")) {
      continue; // unknown flag
    } else if (REV.test(p) && revs.length < MAX_REVS) {
      revs.push(p);
    }
    // absolute paths, extra revs, junk — dropped
  }
  const out = [...flags, ...revs];
  return out.length ? out : ["HEAD"];
}

function isSessionExpiredText(text: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes("session expired") ||
    t.includes("re-initializing claude") ||
    t.includes("chat input not found")
  );
}

/** Short greetings / chitchat — must not trigger file reads or Claude. */
function isTrivialChat(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length > 40) return false;
  return /^(hi|hey|hello|hola|yo|sup|hiya|thanks|thank you|thx|ty|ok|okay|cool|nice|great|cheers|bye|good morning|good evening|good night)[\s!.?]*$/i.test(
    t
  );
}

/** Edit-style asks still need the Ollama router (for apply_patch). */
function wantsLocalEdits(text: string): boolean {
  return /\b(fix|implement|patch|refactor|edit|modify|rewrite|apply|create file|update file|write tests|add tests|change the code|delete|rename)\b/i.test(
    text
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
