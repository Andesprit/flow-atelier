import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Meter, Plans, short } from "@/features/work/Meter";
import type { ChatDetail, PlanLimit } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "limits" ? [] : name === "lookAtLimits" ? [{ harness: "codex", at: Date.now() / 1000, limits: [weekly(0.77)] }] : {});
  } }),
}));
const weekly = (used: number): PlanLimit => ({ name: "Weekly limit", used, resets: Date.now() / 1000 + 86_400, status: "ok" });
const chat = {
  id: "c", kind: "agent", space: "/demo", state: "idle", title: "New flow", harness: "codex", level: "ask",
  options: [], commands: [{ name: "compact", description: "" }], images: false, usage: { used: 50, size: 200, cost: null },
  queue: [], paused: false, connecting: false, note: null,
} as ChatDetail;
beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows how full a flow is, or the limit that is almost reached", () => {
  const { rerender } = render(<Meter chat={{ ...chat, plan: [weekly(0.3)] }} className="" />);
  screen.getByRole("button", { name: "What is left: 25% full" });
  rerender(<Meter chat={{ ...chat, plan: [weekly(0.92)] }} className="" />);
  screen.getByRole("button", { name: "What is left: Weekly 92%" });
  rerender(<Meter chat={{ ...chat, usage: null, plan: [] }} className="" />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(short({ ...weekly(0), used: null, status: "allowed_warning" })).toBe("Weekly allowed warning");
});

it("makes room in the agent's memory with its own command", async () => {
  render(<Meter chat={{ ...chat, plan: [weekly(0.3)] }} className="" />);
  fireEvent.click(screen.getByRole("button", { name: /What is left/ }));
  expect(screen.getByRole("meter", { name: "Weekly limit" }).getAttribute("aria-valuenow")).toBe("30");
  fireEvent.click(screen.getByRole("button", { name: "Make room in its memory" }));
  await waitFor(() => expect(calls.list).toEqual([["sendMessage", "c", { text: "/compact" }]]));
});

it("asks the agents when a person wants to know now", async () => {
  render(<Plans />);
  await screen.findByText(/Agents tell it while they work/);
  fireEvent.click(screen.getByRole("button", { name: "Look now" }));
  await screen.findByText("77% used");
  screen.getByText("codex, now");
  screen.getByText(/Starts again tomorrow at/);
});
