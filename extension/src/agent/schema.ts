/** Strict JSON schema for Ollama agent control steps */

export type PatchChange = {
  path: string;
  /** Full-file replacement (legacy / large rewrites) */
  newContent?: string;
  /** Targeted edits — preferred for small changes */
  hunks?: {
    /** 1-indexed start line (inclusive) */
    startLine: number;
    /** 1-indexed end line (inclusive) — replaced by newLines */
    endLine: number;
    newLines: string[];
  }[];
};

export type AgentStep =
  | { step_type: "answer"; text: string }
  | { step_type: "request_context"; paths: string[]; reason?: string }
  | { step_type: "request_claude"; claudePrompt: string; contextPaths?: string[] }
  | { step_type: "direct_answer"; claudePrompt: string; contextPaths?: string[] }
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
  | { step_type: "find_symbol"; query: string }
  | { step_type: "git_diff"; args?: string };

/** Router context budget — enough for tree + a few tool results. */
export const CONTEXT_CHAR_BUDGET = 14_000;

/**
 * Injected on hard turns so the local model plans like a coding agent
 * before handing work to Claude.
 */
export const AGENT_PLANNING_HINT = `You are the LOCAL planning agent (Ollama). Claude is the specialist who writes deep analysis/code.

Think in this order (you may take several tool steps first):
1) Understand the user goal (review / bug / send files / security / explain / implement).
2) Identify which REAL workspace paths matter (from tree/candidates — never invent).
3) If unsure of paths: list_dir or search_workspace or request_context.
4) When you have enough paths: direct_answer with a clear claudePrompt + contextPaths.

Agent knowledge:
- Security / weak points → auth, session, websocket, config, dependencies, API routers, secrets handling.
- "files Claude asked for" → use those exact paths from the priority list.
- Websockets → prefer …/websocket/manager.py, handlers.py, related routers.
- Backend reviews → main entry, routers, services, workers — not only README.
- Bug fixes → open the failing file + nearby imports; prefer request_claude/direct_answer with those paths.
- Never README alone for code tasks.
- Never ask the user to paste files — attach paths via contextPaths.
- Do NOT solve the whole problem yourself — Claude does that. Your job is plan + pick files + write a sharp claudePrompt.
- claudePrompt should state: goal, constraints, and which areas to inspect.

Reply with EXACTLY one JSON object per turn.`;

export const AGENT_SYSTEM_PROMPT = `You are a coding AGENT router inside VS Code (Claude Bridge).
Reply with EXACTLY one JSON object. No markdown fences. No prose outside JSON.

You plan and gather context. Claude does the heavy coding/analysis.

Valid step_type values:
- answer — greetings/thanks ONLY. {"step_type":"answer","text":"Hey!"}
- list_dir — explore folders. {"step_type":"list_dir","dir":"backend"}
- search_workspace — find text. {"step_type":"search_workspace","query":"WebSocket","includePattern":"*.py"}
- find_symbol — find defs. {"step_type":"find_symbol","query":"get_client_ip"}
- request_context — read files. {"step_type":"request_context","paths":["backend/main.py"]}
- git_diff — see changes. {"step_type":"git_diff","args":"HEAD"}
- direct_answer — hand off to Claude (PREFERRED for real work). {"step_type":"direct_answer","claudePrompt":"...","contextPaths":["a.py","b.py"]}
- request_claude — same as direct_answer
- apply_patch — only if YOU already know exact edits

Planning rules:
1. Hard tasks: explore (list_dir / search / request_context) THEN direct_answer.
2. Always put concrete repo-relative paths in contextPaths for code work.
3. Build claudePrompt as a brief agent brief: goal + what to look for + constraints.
4. Greetings → answer only.
5. Prefer hunks over newContent for small patches.
6. One JSON object per reply.`;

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
    "direct_answer",
    "apply_patch",
    "search_workspace",
    "list_dir",
    "find_symbol",
    "git_diff",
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
    const type =
      parsed.step_type === "direct_answer" || parsed.direct_answer ? "direct_answer" : "request_claude";
    return {
      step_type: type as "direct_answer" | "request_claude",
      claudePrompt: parsed.claudePrompt,
      contextPaths: Array.isArray(parsed.contextPaths)
        ? (parsed.contextPaths as string[])
        : undefined,
    };
  }

  return null;
}
