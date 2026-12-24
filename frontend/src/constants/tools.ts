import type { ToolType } from "@/types/conduit";

/** What can do a step. The one list of them, for the designer and the board. */
export interface ToolMeta {
  name: ToolType;
  label: string;
  desc: string;
}

export const TOOL_META: ToolMeta[] = [
  { name: "tool:bash", label: "Command", desc: "Runs in a shell" },
  { name: "tool:hitl", label: "Question", desc: "Waits for your answer" },
  { name: "tool:conduit", label: "Workflow", desc: "Runs another workflow inside this one" },
  { name: "harness:claude-code", label: "Claude Code", desc: "Agent from Anthropic" },
  { name: "harness:codex", label: "Codex", desc: "Agent from OpenAI" },
  { name: "harness:opencode", label: "opencode", desc: "Open source agent" },
  { name: "harness:copilot", label: "Copilot", desc: "Agent from GitHub" },
  { name: "harness:cursor", label: "Cursor", desc: "Agent from Cursor" },
  { name: "harness:gemini", label: "Gemini", desc: "Agent from Google" },
  { name: "harness:qwen-code", label: "Qwen Code", desc: "Agent from Alibaba" },
  { name: "harness:goose", label: "goose", desc: "Open source agent" },
  { name: "harness:amp-acp", label: "Amp", desc: "Agent from Amp" },
  { name: "harness:cline", label: "Cline", desc: "Open source agent" },
  { name: "harness:auggie", label: "Auggie", desc: "Agent from Augment Code" },
];

const LABELS: Record<string, string> = Object.fromEntries(TOOL_META.map((t) => [t.name, t.label]));

/**
 * Who or what does a step, in words, with the model and effort of an agent when it names them.
 * `TOOL_META` is what the designer offers, not all that can run: a workflow may name any agent
 * the server knows, and that one keeps its own name.
 */
export function toolLabel(tool: string): string {
  const [kind, name = "", ...more] = tool.split(":");
  const label = LABELS[`${kind}:${name}`] ?? name.replace(/-/g, " ");
  return [label, ...more].filter(Boolean).join(" · ");
}
