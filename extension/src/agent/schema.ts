/** Strict JSON schema for Ollama agent control steps */

export type PatchChange = {
  path: string;
  newContent?: string;
  hunks?: { startLine: number; endLine: number; newLines: string[] }[];
};

export type AgentStep =
  | { step_type: "answer"; text: string }
  | { step_type: "request_context"; paths: string[]; reason?: string }
  | { step_type: "request_claude"; claudePrompt: string; contextPaths?: string[] }
  | {
      step_type: "apply_patch";
      changes: PatchChange[];
      notes?: string;
    }
  | {
      step_type: "search_workspace";
      query: string;
      includePattern?: string;
    }
  | { step_type: "list_dir"; dir: string }
  | { step_type: "find_symbol"; query: string };

export const CONTEXT_CHAR_BUDGET = 12_000;

export const AGENT_SYSTEM_PROMPT = `You are a coding agent controller in VS Code.
Reply with EXACTLY one JSON object. No markdown. No prose outside JSON.

Every response MUST include "step_type".

Examples:
{"step_type":"answer","text":"Hello — here is a short reply."}
{"step_type":"list_dir","dir":"."}
{"step_type":"request_context","paths":["README.md"]}
{"step_type":"search_workspace","query":"webhook","includePattern":"*.py"}
{"step_type":"find_symbol","query":"ProfileManager"}
{"step_type":"request_claude","claudePrompt":"Implement X","contextPaths":["src/a.ts"]}
{"step_type":"apply_patch","notes":"Fix typo","changes":[{"path":"a.ts","hunks":[{"startLine":1,"endLine":1,"newLines":["// fixed"]}]}]}

Valid step_type values:
- answer — field: text
- request_context — field: paths (string array)
- search_workspace — fields: query, optional includePattern
- find_symbol — field: query (class/function/export name substring)
- list_dir — field: dir
- request_claude — fields: claudePrompt, optional contextPaths (Claude keeps multi-turn memory until /reset)
- apply_patch — field: changes (path + newContent OR hunks)

Rules:
- First explore with list_dir / find_symbol / search_workspace / request_context, then answer.
- Use request_claude only for hard coding work.
- Before request_claude about "this project", set contextPaths to include README.md (and other key files).
- claudePrompt must name the task; never send a vague generic question alone.
- Prefer hunks over newContent for small edits.`;

export function parseAgentStep(raw: string): AgentStep {
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart < 0 || jsonEnd < 0) {
    throw new Error("No JSON object found in model output");
  }
  const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Parsed JSON is missing required field: step_type");
  }
  if (!("step_type" in parsed)) {
    const alt = parsed.type ?? parsed.action ?? parsed.step;
    if (typeof alt === "string") {
      parsed.step_type = alt;
    }
  }
  if (!("step_type" in parsed)) {
    const coerced = coerceAgentStep(parsed);
    if (coerced) return coerced;
    throw new Error("Parsed JSON is missing required field: step_type");
  }
  const validTypes = new Set([
    "answer",
    "request_context",
    "request_claude",
    "apply_patch",
    "search_workspace",
    "list_dir",
    "find_symbol",
  ]);
  if (!validTypes.has(String(parsed.step_type))) {
    throw new Error(`Unknown step_type: "${String(parsed.step_type)}"`);
  }
  return parsed as unknown as AgentStep;
}

function coerceAgentStep(parsed: Record<string, unknown>): AgentStep | null {
  const textFields = ["text", "message", "content", "response", "answer", "description"];
  for (const key of textFields) {
    const v = parsed[key];
    if (typeof v === "string" && v.trim()) {
      return { step_type: "answer", text: v.trim() };
    }
  }

  if (Array.isArray(parsed.paths) && parsed.paths.every((p) => typeof p === "string")) {
    return { step_type: "request_context", paths: parsed.paths as string[] };
  }

  const dir =
    (typeof parsed.dir === "string" && parsed.dir) ||
    (typeof parsed.directory === "string" && parsed.directory) ||
    (parsed.root_dir || parsed.repo_root ? "." : "");
  if (dir) {
    return { step_type: "list_dir", dir: String(dir) };
  }

  if (typeof parsed.query === "string") {
    if (parsed.step_type === "find_symbol" || parsed.find_symbol) {
      return { step_type: "find_symbol", query: parsed.query };
    }
    return {
      step_type: "search_workspace",
      query: parsed.query,
      includePattern: typeof parsed.includePattern === "string" ? parsed.includePattern : undefined,
    };
  }

  if (typeof parsed.claudePrompt === "string") {
    return {
      step_type: "request_claude",
      claudePrompt: parsed.claudePrompt,
      contextPaths: Array.isArray(parsed.contextPaths)
        ? (parsed.contextPaths as string[])
        : undefined,
    };
  }

  return null;
}
