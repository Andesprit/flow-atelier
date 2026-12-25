import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { PastDialog, showPast } from "@/features/work/Past";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: (error: unknown) => (error as Error).message,
  api: {
    agents: () => Promise.resolve(["codex", "claude-code", "gemini", "rare"].map((id) => ({ id, available: id !== "gemini", installed: id !== "rare" }))),
    past: (_: string, harness: string) => (harness === "codex" ? Promise.reject(new Error("not signed in"))
      : Promise.resolve([{ id: "one", title: "Fix the login", updatedAt: 10 }, { id: "two", title: "", updatedAt: 20 }])),
    openPast: (body: unknown) => { calls.list.push([body]); return Promise.resolve({ id: "new", kind: "agent", space: "/demo" }); },
  },
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }] });
  useLayout.setState({ space: "/demo", desks: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("lists what the installed agents did here, and opens one as a flow", async () => {
  render(<PastDialog />);
  showPast("/demo");
  const rows = await screen.findAllByRole("button", { name: /claude-code/ });
  expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("No title"), expect.stringContaining("Fix the login")]);
  await screen.findByText("codex: not signed in");
  fireEvent.click(rows[1]);
  await waitFor(() => expect(screen.queryByText("Earlier conversations")).toBeNull());
  expect(calls.list).toEqual([[{ space: "/demo", harness: "claude-code", id: "one", title: "Fix the login", level: "edits" }]]);
  expect(useLayout.getState().desks["/demo"]!.tabs[0].root).toMatchObject({ view: { kind: "chat", ref: "new" } });
});
