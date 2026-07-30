import { extractMentionedPaths, needsRouterThinking, wantsActiveFile, extractTopicKeywords } from "./paths";

describe("extractMentionedPaths", () => {
  it("finds bare filenames", () => {
    expect(extractMentionedPaths("send main.py to claude")).toEqual(["main.py"]);
  });

  it("finds relative paths and backticks", () => {
    expect(extractMentionedPaths("look at `backend/main.py` and auth.ts")).toEqual([
      "backend/main.py",
      "auth.ts",
    ]);
  });

  it("strips trailing punctuation", () => {
    expect(extractMentionedPaths("Open README.md.")).toEqual(["README.md"]);
  });

  it("ignores absolute paths and parent traversal", () => {
    expect(extractMentionedPaths("see C:\\foo\\bar.py and ../secret.env")).toEqual([]);
  });

  it("dedupes case-insensitively", () => {
    expect(extractMentionedPaths("Main.py and main.py")).toEqual(["Main.py"]);
  });
});

describe("wantsActiveFile", () => {
  it("detects this-file phrasing", () => {
    expect(wantsActiveFile("explain this file")).toBe(true);
    expect(wantsActiveFile("send main.py")).toBe(false);
  });
});

describe("needsRouterThinking", () => {
  it("flags vague multi-file / audit asks", () => {
    expect(needsRouterThinking("send all relevant files to claude and find weak points")).toBe(true);
    expect(needsRouterThinking("send all relevent files to claude and ask it to find week points")).toBe(true);
    expect(needsRouterThinking("send the files claude asked for")).toBe(true);
    expect(needsRouterThinking("send websockets file to claude")).toBe(true);
    expect(needsRouterThinking("review the codebase")).toBe(true);
    expect(needsRouterThinking("what does README say")).toBe(false);
    expect(needsRouterThinking("explain auth briefly")).toBe(false);
  });
});

describe("extractTopicKeywords", () => {
  it("keeps topic words like websocket", () => {
    expect(extractTopicKeywords("send websockets file to claude")).toContain("websockets");
    expect(extractTopicKeywords("send manager.py handlers")).toEqual(
      expect.arrayContaining(["manager", "handlers"])
    );
  });
});
