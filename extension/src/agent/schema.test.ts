import { parseAgentStep, AgentStep } from "./schema";

describe("parseAgentStep", () => {

  // ── Valid step types ────────────────────────────────────────────────────

  it("parses an answer step", () => {
    const raw = JSON.stringify({ step_type: "answer", text: "Hello!" });
    const step = parseAgentStep(raw) as { step_type: "answer"; text: string };
    expect(step.step_type).toBe("answer");
    expect(step.text).toBe("Hello!");
  });

  it("parses a request_context step", () => {
    const raw = JSON.stringify({ step_type: "request_context", paths: ["src/app.py"] });
    const step = parseAgentStep(raw) as { step_type: "request_context"; paths: string[] };
    expect(step.step_type).toBe("request_context");
    expect(step.paths).toEqual(["src/app.py"]);
  });

  it("parses a request_claude step with optional contextPaths", () => {
    const raw = JSON.stringify({
      step_type: "request_claude",
      claudePrompt: "Fix this bug",
      contextPaths: ["main.py"],
    });
    const step = parseAgentStep(raw) as AgentStep & {
      step_type: "request_claude";
      claudePrompt: string;
      contextPaths?: string[];
    };
    expect(step.step_type).toBe("request_claude");
    expect(step.claudePrompt).toBe("Fix this bug");
    expect(step.contextPaths).toEqual(["main.py"]);
  });

  it("parses an apply_patch step with newContent", () => {
    const raw = JSON.stringify({
      step_type: "apply_patch",
      changes: [{ path: "foo.py", newContent: "print('hi')" }],
      notes: "Initial version",
    });
    const step = parseAgentStep(raw) as AgentStep & {
      step_type: "apply_patch";
      changes: { path: string; newContent?: string }[];
      notes?: string;
    };
    expect(step.step_type).toBe("apply_patch");
    expect(step.changes[0].path).toBe("foo.py");
    expect(step.changes[0].newContent).toBe("print('hi')");
    expect(step.notes).toBe("Initial version");
  });

  it("parses an apply_patch step with hunks", () => {
    const raw = JSON.stringify({
      step_type: "apply_patch",
      changes: [
        {
          path: "foo.py",
          hunks: [{ startLine: 5, endLine: 7, newLines: ["x = 1", "y = 2"] }],
        },
      ],
    });
    const step = parseAgentStep(raw) as AgentStep & {
      step_type: "apply_patch";
      changes: { path: string; hunks?: { startLine: number; endLine: number; newLines: string[] }[] }[];
    };
    expect(step.step_type).toBe("apply_patch");
    expect(step.changes[0].hunks![0].startLine).toBe(5);
    expect(step.changes[0].hunks![0].newLines).toEqual(["x = 1", "y = 2"]);
  });

  it("parses a search_workspace step", () => {
    const raw = JSON.stringify({
      step_type: "search_workspace",
      query: "is_rate_limited",
      includePattern: "*.py",
    });
    const step = parseAgentStep(raw) as AgentStep & {
      step_type: "search_workspace";
      query: string;
      includePattern?: string;
    };
    expect(step.step_type).toBe("search_workspace");
    expect(step.query).toBe("is_rate_limited");
    expect(step.includePattern).toBe("*.py");
  });

  it("parses a list_dir step", () => {
    const raw = JSON.stringify({ step_type: "list_dir", dir: "src/utils" });
    const step = parseAgentStep(raw) as { step_type: "list_dir"; dir: string };
    expect(step.step_type).toBe("list_dir");
    expect(step.dir).toBe("src/utils");
  });

  // ── JSON embedded in markdown fences ────────────────────────────────────

  it("extracts JSON from markdown code fence", () => {
    const raw = `Sure, here you go:\n\`\`\`json\n${JSON.stringify({ step_type: "answer", text: "done" })}\n\`\`\``;
    const step = parseAgentStep(raw) as { step_type: "answer"; text: string };
    expect(step.step_type).toBe("answer");
  });

  it("handles leading/trailing whitespace", () => {
    const raw = `\n  ${JSON.stringify({ step_type: "answer", text: "ok" })}  \n`;
    const step = parseAgentStep(raw);
    expect(step.step_type).toBe("answer");
  });

  // ── Error cases ──────────────────────────────────────────────────────────

  it("throws when no JSON object found", () => {
    expect(() => parseAgentStep("No JSON here at all")).toThrow("No JSON object found");
  });

  it("coerces JSON with text field when step_type is missing", () => {
    const step = parseAgentStep(JSON.stringify({ text: "hello" })) as {
      step_type: "answer";
      text: string;
    };
    expect(step.step_type).toBe("answer");
    expect(step.text).toBe("hello");
  });

  it("throws on unknown step_type", () => {
    expect(() =>
      parseAgentStep(JSON.stringify({ step_type: "do_something_weird" }))
    ).toThrow("Unknown step_type");
  });

  it("throws on malformed JSON", () => {
    expect(() => parseAgentStep("{step_type: answer}")).toThrow();
  });
});
