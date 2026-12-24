import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InteractionSettings } from "@/features/designer/components/InteractionSettings";
import { ToolPanel } from "@/features/designer/components/ToolPanel";
import { interactionError } from "@/features/designer/interaction-policy";
import type { InteractionPolicy } from "@/types/conduit";

// jsdom does not implement scrolling; Radix scrolls the focused menu option.
HTMLElement.prototype.scrollIntoView ??= () => {};

const configured: InteractionPolicy = {
  questions: "hybrid", permissions: "human",
  supervisor: { tool: "harness:custom-agent", instructions: "Keep public API stable", maxReplies: 3 },
};

function Editor({ initial = configured }: { initial?: InteractionPolicy }) {
  const [policy, setPolicy] = useState<InteractionPolicy | null>(initial);
  return <>
    <InteractionSettings value={policy} onChange={setPolicy} />
    <button disabled={!!interactionError(policy)}>Save</button>
    <pre data-testid="policy">{JSON.stringify(policy)}</pre>
  </>;
}

function openSettings() {
  fireEvent.click(screen.getByText("Who answers the agents"));
}

function selectMode(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: option }));
}

afterEach(cleanup);

describe("Interaction settings", () => {
  it("keeps settings collapsed until requested", () => {
    render(<Editor />);
    expect(document.querySelector("details")?.open).toBe(false);
    expect(screen.getByText("Questions: Another agent, which can ask me")).toBeTruthy();
    expect(screen.getByText("Permissions: Always ask me")).toBeTruthy();
    openSettings();
    expect(document.querySelector("details")?.open).toBe(true);
    expect(screen.getByRole("combobox", { name: "Questions" })).toBeTruthy();
  });

  it("preserves instructions and limits when the policy is disabled and enabled", () => {
    render(<Editor />);
    openSettings();
    fireEvent.click(screen.getByRole("checkbox", { name: "The same for all of its agents" }));
    expect(screen.getByTestId("policy").textContent).toBe("null");
    fireEvent.click(screen.getByRole("checkbox", { name: "The same for all of its agents" }));
    expect(JSON.parse(screen.getByTestId("policy").textContent!)).toEqual(configured);
  });

  it("reports invalid names beside the field and prevents saving", () => {
    render(<Editor />);
    openSettings();
    const input = screen.getByRole("textbox", { name: "Agent that decides" });
    fireEvent.change(input, { target: { value: "codex" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("status").textContent).toContain("harness:codex");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "harness:my-private-agent" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("accepts the bracketed model IDs advertised by Claude ACP", () => {
    render(<Editor />);
    openSettings();
    const input = screen.getByRole("textbox", { name: "Agent that decides" });
    fireEvent.change(input, { target: { value: "harness:claude-code:opus[1m]" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("accepts a reasoning effort after the model, but not a fourth segment", () => {
    render(<Editor />);
    openSettings();
    const input = screen.getByRole("textbox", { name: "Agent that decides" });
    fireEvent.change(input, { target: { value: "harness:claude-code:opus[1m]:xhigh" } });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.change(input, { target: { value: "harness:codex:gpt-5.6-sol:high:max" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not submit an unused supervisor but restores it when switching back", () => {
    render(<Editor />);
    openSettings();
    selectMode("Questions", "Always ask me");
    expect(JSON.parse(screen.getByTestId("policy").textContent!).supervisor).toBeUndefined();
    selectMode("Questions", "Another agent decides");
    expect(JSON.parse(screen.getByTestId("policy").textContent!).supervisor).toEqual(configured.supervisor);
    expect(screen.getByRole("textbox", { name: "What to go by" })).toBeTruthy();
  });

  it("does not restore another conduit's policy after switching conduits", () => {
    const onChange = vi.fn();
    const props = { isNew: false, onChange, onAddTask: vi.fn(), onAddInput: vi.fn(), onRemoveInput: vi.fn() };
    const first = { name: "first", description: "", inputs: {}, tasks: [], interaction: configured };
    const { rerender } = render(<ToolPanel {...props} conduit={first} />);
    openSettings();
    fireEvent.click(screen.getByRole("checkbox", { name: "The same for all of its agents" }));
    rerender(<ToolPanel {...props} conduit={{ ...first, name: "second", interaction: null }} />);
    expect(screen.getByText("Each step decides for itself")).toBeTruthy();
    expect(document.querySelector("details")?.open).toBe(false);
    openSettings();
    fireEvent.click(screen.getByRole("checkbox", { name: "The same for all of its agents" }));
    expect(onChange).toHaveBeenLastCalledWith({ interaction: { questions: "human", permissions: "approve_all" } });
  });
});
