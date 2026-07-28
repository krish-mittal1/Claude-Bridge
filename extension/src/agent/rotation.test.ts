/**
 * Tests for Claude profile rotation in AgentController.
 * Uses Jest module mocking to intercept the dynamic `import("./claude")`.
 */

import { AgentController, UiMessage } from "./controller";

// ── mock the claude module ───────────────────────────────────────────────────

const mockClaudeStream = jest.fn();
const mockGetClaudeConfig = jest.fn();

jest.mock("./claude", () => ({
  claudeStream: (...args: unknown[]) => mockClaudeStream(...args),
  getClaudeConfig: () => mockGetClaudeConfig(),
}));

// ── helpers ──────────────────────────────────────────────────────────────────

function makeController(): { controller: AgentController; messages: UiMessage[] } {
  const messages: UiMessage[] = [];
  const controller = new AgentController((msg) => messages.push(msg));
  return { controller, messages };
}

async function* yieldText(text: string): AsyncGenerator<string> {
  yield text;
}

async function* rateLimitError(): AsyncGenerator<never> {
  const err = Object.assign(new Error("rate limited"), { status: 429 });
  throw err;
  // unreachable but satisfies the return type
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe("Claude profile rotation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetClaudeConfig.mockReturnValue({ profiles: ["default", "work", "personal"] });
  });

  it("advances profileIndex after a successful call", async () => {
    mockClaudeStream.mockImplementation(() => yieldText("hello"));

    const { controller } = makeController();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (controller as any).callClaudeWithRotation("test prompt");

    // profileIndex should now be 1 (next after position 0)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((controller as any).profileIndex).toBe(1);
  });

  it("rotates to the next profile on 429", async () => {
    mockClaudeStream
      .mockImplementationOnce(() => rateLimitError())   // profile 0 → 429
      .mockImplementationOnce(() => yieldText("ok"));   // profile 1 → success

    const { controller, messages } = makeController();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (controller as any).callClaudeWithRotation("test prompt");

    expect(result).toBe("ok");
    expect(mockClaudeStream).toHaveBeenCalledTimes(2);
    const statusTexts = messages
      .filter((m) => m.type === "status")
      .map((m) => (m as { type: "status"; text: string }).text);
    expect(statusTexts.some((t) => t.includes("Rate limited"))).toBe(true);
  });

  it("throws when all profiles are rate-limited", async () => {
    mockClaudeStream.mockImplementation(() => rateLimitError());

    const { controller } = makeController();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect((controller as any).callClaudeWithRotation("test")).rejects.toThrow(
      "rate-limited or unavailable"
    );
    // Should have tried all 3 profiles (default + work + personal)
    expect(mockClaudeStream).toHaveBeenCalledTimes(3);
  });

  it("starts from profileIndex, not always from 0", async () => {
    mockClaudeStream.mockImplementation(() => yieldText("response"));

    const { controller } = makeController();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (controller as any).profileIndex = 2;  // start from "personal"
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (controller as any).callClaudeWithRotation("test prompt");

    // First call should use index 2 ("personal"), not index 0 ("default")
    const firstCallProfileId = mockClaudeStream.mock.calls[0][1] as string;
    expect(firstCallProfileId).toBe("personal");
  });

  it("emits streamEnd after a successful call", async () => {
    mockClaudeStream.mockImplementation(() => yieldText("hello world"));

    const { controller, messages } = makeController();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (controller as any).callClaudeWithRotation("test");

    expect(messages.some((m) => m.type === "streamEnd")).toBe(true);
  });

  it("forwards stream deltas to the post callback", async () => {
    async function* multiDelta(): AsyncGenerator<string> {
      yield "Hello";
      yield " world";
    }
    mockClaudeStream.mockImplementation(() => multiDelta());

    const { controller, messages } = makeController();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (controller as any).callClaudeWithRotation("test");

    expect(result).toBe("Hello world");
    const deltas = messages
      .filter((m) => m.type === "stream")
      .map((m) => (m as { type: "stream"; delta: string }).delta);
    expect(deltas).toEqual(["Hello", " world"]);
  });
});
