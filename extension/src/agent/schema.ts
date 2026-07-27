/** Strict JSON schema for Ollama agent control steps */

export type AgentStep =
  | { step_type: "answer"; text: string }
  | { step_type: "request_context"; paths: string[]; reason?: string }
  | { step_type: "request_claude"; claudePrompt: string; contextPaths?: string[] }
  | {
      step_type: "apply_patch";
      changes: ({
        path: string;
        /** Full new file content (replaces entire file) */
        newContent?: string;
        /** Targeted line-range edits — preferred when only a few lines change */
        hunks?: { startLine: number; endLine: number; newLines: string[] }[];
      })[];
      notes?: string;
    }
  | {
      step_type: "search_workspace";
      /** Regex or literal string to search for */
      query: string;
      /** Glob pattern to limit which files are searched, e.g. "*.py" */
      includePattern?: string;
    }
  | { step_type: "list_dir"; dir: string };

export const AGENT_SYSTEM_PROMPT = `You are a coding agent controller embedded in VS Code. You MUST respond with a single JSON object only — no markdown fences, no extra text.

Valid step_type values:
- "answer": reply to user directly (field: text)
- "request_context": need file contents (field: paths — array of relative file paths)
- "search_workspace": search for a pattern across files (fields: query string, optional includePattern glob like "*.py")
- "list_dir": list a subdirectory (field: dir — relative path, e.g. "src/utils")
- "request_claude": delegate hard coding to Claude (fields: claudePrompt, optional contextPaths)
- "apply_patch": propose file edits (field: changes array).
    Each change must have "path" and either:
      "newContent" (full file string) for small/new files, OR
      "hunks" (array of {startLine, endLine, newLines}) for targeted edits (1-indexed, inclusive).
    Optional "notes" field for a short human-readable summary.

Rules:
- Use search_workspace before request_context when you need to find where something is defined.
- Use list_dir to explore unfamiliar directories before reading every file.
- Use hunks (not newContent) when changing fewer than 30 lines of a large file.
- Use request_claude only for non-trivial implementation. For simple questions use answer.`;

export function parseAgentStep(raw: string): AgentStep {
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart < 0 || jsonEnd < 0) {
    throw new Error("No JSON object found in model output");
  }
  const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as AgentStep;
  if (!parsed || typeof parsed !== "object" || !("step_type" in parsed)) {
    throw new Error("Parsed JSON is missing required field: step_type");
  }
  const validTypes = new Set([
    "answer",
    "request_context",
    "request_claude",
    "apply_patch",
    "search_workspace",
    "list_dir",
  ]);
  if (!validTypes.has((parsed as { step_type: string }).step_type)) {
    throw new Error(
      `Unknown step_type: "${(parsed as { step_type: string }).step_type}"`
    );
  }
  return parsed;
}
