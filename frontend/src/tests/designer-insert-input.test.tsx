// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Conduit, ConduitTask, ToolType } from "@/types/conduit";
import { Inspector } from "@/features/designer/components/Inspector";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

/** Insert `input` at `at` (default: the end) of a task and return its new text. */
function insert(tool: ToolType, text: string, input: string, at = text.length) {
  const task: ConduitTask = { name: "t", tool, description: "d", task: text, dependsOn: [] };
  const inputs = { [input]: "what it is" };
  const conduit: Conduit = { name: "c", description: "d", inputs, tasks: [task] };
  const onUpdateTask = vi.fn();
  render(
    <Inspector task={task} conduit={conduit} conduits={[]} conduitInputs={inputs}
      onUpdateTask={onUpdateTask} onAddInput={() => {}} />,
  );
  const body = screen.getByDisplayValue(text, { normalizer: (s) => s }) as HTMLTextAreaElement;
  body.setSelectionRange(at, at);
  fireEvent.click(screen.getByRole("button", { name: /Insert an input/ }));
  fireEvent.click(screen.getByRole("button", { name: input }));
  return onUpdateTask.mock.calls[0][1].task;
}

describe("inserting an input in the designer", () => {
  it.each([
    ["name", 'echo "$INPUT_NAME"'],
    ["repo-url", 'echo "$INPUT_REPO_URL"'],
    ["run_path2", 'echo "$INPUT_RUN_PATH2"'],
  ])("reads %s from a quoted variable in a shell step", (input, expected) => {
    expect(insert("tool:bash", "echo ", input)).toBe(expected);
  });

  it.each([
    ['echo "hello "', 12, 'echo "hello ${INPUT_NAME}"'],
    ['echo \\"x\\" ', undefined, 'echo \\"x\\" "$INPUT_NAME"'],
  ])("stays inside the double quotes the author already opened: %s", (text, at, expected) => {
    expect(insert("tool:bash", text, "name", at)).toBe(expected);
  });

  it.each(["harness:claude-code", "tool:hitl"] as ToolType[])("keeps the template for %s", (tool) => {
    expect(insert(tool, "Say hi to ", "repo-url")).toBe("Say hi to {{inputs.repo-url}}");
  });
});
