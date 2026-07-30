/** File extensions we treat as path mentions in user chat. */
const FILE_EXT =
  "py|ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|cs|cpp|cxx|cc|c|h|hpp|rb|php|swift|md|json|yml|yaml|toml|ini|cfg|sql|sh|bash|ps1|bat|html|css|scss|vue|svelte|txt|env|dockerfile";

/**
 * Pull path-like tokens from user text (backticks, relative paths, bare filenames).
 * Does not touch the filesystem — callers resolve against the workspace.
 */
export function extractMentionedPaths(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();

  const push = (raw: string) => {
    let p = raw.trim().replace(/\\/g, "/").replace(/^["']|["']$/g, "");
    // Strip trailing punctuation from prose ("main.py.")
    p = p.replace(/[.,;:!?)]+$/g, "");
    if (!p || p.length > 260) return;
    if (p.startsWith("/") || /^[a-zA-Z]:\//.test(p)) return; // absolute — ignore
    if (p.includes("..")) return;
    const key = p.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(p);
  };

  // `path/to/file.ext` or `file.ext`
  const tickRe = /`([^`\n]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = tickRe.exec(text)) !== null) {
    const inner = m[1].trim();
    if (/\.[a-z0-9]+$/i.test(inner) || inner.includes("/")) push(inner);
  }

  // Bare relative paths / filenames with known extensions
  const pathRe = new RegExp(
    `(?<![\\w./-])((?:[\\w.-]+/)*[\\w.-]+\\.(?:${FILE_EXT}))(?![\\w./-])`,
    "gi"
  );
  while ((m = pathRe.exec(text)) !== null) {
    // Skip Windows/Unix absolute fragments like C:\foo\bar.py → bar.py
    const idx = m.index;
    if (idx > 0 && /[\\/]/.test(text[idx - 1]!)) continue;
    push(m[1]);
  }

  return found;
}

/** True when the user is asking about the currently open editor file. */
export function wantsActiveFile(text: string): boolean {
  return /\b(this file|current file|open file|the open file|explain this|review this|what's in this|what is this)\b/i.test(
    text
  );
}

/**
 * Asks that need real source files gathered — do NOT skip to Claude with only README.
 * Tolerates common typos (relevent, week points).
 */
export function needsRouterThinking(text: string): boolean {
  const t = text.toLowerCase();
  if (/\bsend\b[\s\S]{0,40}\bfiles?\b/.test(t)) return true;
  if (/\b(all|relevant|relevent|source)\b[\s\S]{0,20}\bfiles?\b/.test(t)) return true;
  if (/\b(codebase|whole project|entire project|entire codebase)\b/.test(t)) return true;
  if (/\b(weak|week)\s*points?\b/.test(t)) return true;
  if (/\b(vulnerabilit|security review|audit)\b/.test(t)) return true;
  if (/\bfind\b[\s\S]{0,20}\b(bugs|issues|problems|weak|week)\b/.test(t)) return true;
  if (/\breview\b[\s\S]{0,20}\b(code|project|backend|app)\b/.test(t)) return true;
  if (/\banalyze\b[\s\S]{0,20}\b(code|project|backend|app)\b/.test(t)) return true;
  if (/\blook (through|over)\b[\s\S]{0,20}\b(code|project)\b/.test(t)) return true;
  if (/\bscan\b[\s\S]{0,20}\b(code|project)\b/.test(t)) return true;
  if (/\b(websocket|websockets|handlers?|manager)\b/.test(t)) return true;
  if (/\b(asked for|claude asked|files? (it|claude) (asked|wants|needs))\b/.test(t)) return true;
  return false;
}

const TOPIC_STOP = new Set([
  "send", "the", "files", "file", "claude", "asked", "for", "all", "and", "ask",
  "to", "find", "with", "from", "this", "that", "please", "just", "want", "needs",
  "need", "into", "about", "project", "code", "source", "relevant", "relevent",
  "week", "weak", "points", "point", "them", "those", "these", "also", "now",
]);

/** Topic words used to boost matching workspace paths (e.g. websocket → …/websocket/…). */
export function extractTopicKeywords(text: string): string[] {
  const words = text.toLowerCase().match(/\b[a-z][a-z0-9_]{2,}\b/g) || [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const w of words) {
    if (TOPIC_STOP.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= 14) break;
  }
  return out;
}
