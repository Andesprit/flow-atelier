import { describe, it, expect } from "vitest";
import { TOOL_META, toolLabel } from "@/constants/tools";

const names = TOOL_META.map((t) => t.name);

describe("TOOL_META", () => {
  it("keeps the three built-in tools", () => {
    expect(names).toEqual(
      expect.arrayContaining(["tool:bash", "tool:hitl", "tool:conduit"]),
    );
  });

  it("still offers the harnesses that predate the ACP registry", () => {
    expect(names).toEqual(
      expect.arrayContaining([
        "harness:claude-code",
        "harness:codex",
        "harness:opencode",
        "harness:copilot",
        "harness:cursor",
      ]),
    );
  });

  it("offers the newer registry agents", () => {
    expect(names).toEqual(
      expect.arrayContaining([
        "harness:gemini",
        "harness:qwen-code",
        "harness:goose",
        "harness:amp-acp",
        "harness:cline",
        "harness:auggie",
      ]),
    );
  });

  it("has no duplicate entries", () => {
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("toolLabel", () => {
  it("says the name a person knows", () => {
    expect(toolLabel("tool:bash")).toBe("Command");
    expect(toolLabel("harness:gemini")).toBe("Gemini");
  });

  it("falls back for an agent outside the default palette", () => {
    // The palette is not the set of legal tools: the server accepts any
    // registered harness:<name>, and those must still render.
    expect(toolLabel("harness:my-private-agent")).toBe("my private agent");
    expect(toolLabel("harness:claude-code:opus:high")).toContain("Claude Code");
  });
});
