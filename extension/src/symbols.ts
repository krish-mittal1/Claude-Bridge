import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

const SKIP = new Set([
  "node_modules",
  ".git",
  "venv",
  "venv311",
  ".venv",
  "__pycache__",
  "out",
  "dist",
  ".next",
  "build",
]);

const EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".cs",
]);

const PATTERNS: { lang: RegExp; re: RegExp }[] = [
  {
    lang: /\.(ts|tsx|js|jsx)$/,
    re: /(?:export\s+)?(?:async\s+)?(?:function|class|const|let|var|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g,
  },
  {
    lang: /\.py$/,
    re: /(?:^|\n)(?:async\s+)?(?:def|class)\s+([A-Za-z_][\w]*)/g,
  },
  {
    lang: /\.go$/,
    re: /(?:^|\n)func\s+(?:\([^)]+\)\s+)?([A-Za-z_][\w]*)/g,
  },
  {
    lang: /\.rs$/,
    re: /(?:^|\n)(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|type)\s+([A-Za-z_][\w]*)/g,
  },
];

export type SymbolHit = { name: string; path: string; line: number; kind: string };

/** Lightweight regex symbol index for the open workspace. */
export function findSymbols(query: string, limit = 40): SymbolHit[] {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return [];
  const root = folder.uri.fsPath;
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SymbolHit[] = [];

  const walk = (dir: string, depth: number) => {
    if (hits.length >= limit || depth > 8) return;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (hits.length >= limit) return;
      if (SKIP.has(ent.name) || ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!EXTS.has(ext)) continue;
      let text: string;
      try {
        const st = fs.statSync(full);
        if (st.size > 400_000) continue;
        text = fs.readFileSync(full, "utf8");
      } catch {
        continue;
      }
      const rel = path.relative(root, full).replace(/\\/g, "/");
      for (const { lang, re } of PATTERNS) {
        if (!lang.test(ext)) continue;
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
          const name = m[1];
          if (!name.toLowerCase().includes(q)) continue;
          const line = text.slice(0, m.index).split("\n").length;
          const kind = m[0].includes("class")
            ? "class"
            : m[0].includes("interface") || m[0].includes("type") || m[0].includes("trait")
              ? "type"
              : m[0].includes("def") || m[0].includes("fn") || m[0].includes("func") || m[0].includes("function")
                ? "function"
                : "symbol";
          hits.push({ name, path: rel, line, kind });
          if (hits.length >= limit) return;
        }
      }
    }
  };

  walk(root, 0);
  return hits;
}

export function formatSymbolHits(hits: SymbolHit[]): string {
  if (!hits.length) return "(no symbols found)";
  return hits.map((h) => `${h.kind} ${h.name} — ${h.path}:${h.line}`).join("\n");
}
