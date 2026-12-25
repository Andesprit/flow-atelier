import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/context/ThemeContext";
import { useDrafts } from "@/features/work/actions";
import { useData } from "@/features/work/data";
import { useFlowLink } from "@/features/work/Phone";
import { Sidebar } from "@/features/work/Sidebar";
import { useWork } from "@/features/work/store";
import type { Session, Space } from "@/features/work/types";

vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => Promise.resolve(
    name === "agents" ? [{ id: "codex", available: true, installed: true }]
      : name === "newChat" ? { id: "new", kind: "agent", title: "New flow", harness: "codex", state: "idle", space: (args[0] as { space: string }).space }
      : name === "files" ? { files: [] } : []) }),
}));
const demo: Space = { path: "/demo", name: "demo", branch: "main", git: true, home: true, worktrees: [] };
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  useDrafts.setState({ drafts: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function Page() { useFlowLink(); return null; }
const open = () => render(<MemoryRouter initialEntries={["/work/new?text=Look%20at%20this"]}><Page /></MemoryRouter>);
const settle = () => act(() => new Promise((done) => setTimeout(done, 60)));

it("says when the flow of an address is not here", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  useWork.setState({ listed: true, sessions: [] });
  render(<ThemeProvider><MemoryRouter initialEntries={["/work/flow/none"]}><Page /><Toaster /></MemoryRouter></ThemeProvider>);
  act(() => { vi.advanceTimersByTime(8100); });
  vi.useRealTimers();
  await screen.findByText(/That flow is not here/);
});

it("writes the shared text when the folders are known", async () => {
  useData.setState({ spaces: [demo], lost: [], read: true });
  useWork.setState({ listed: true, sessions: [] });
  open();
  await settle();
  expect(Object.values(useDrafts.getState().drafts).map((d) => d.text)).toEqual(["Look at this"]);
});

it("writes the shared text when the list of flows comes before the folders", async () => {
  useData.setState({ spaces: null, lost: [], read: false });  // A browser that was not here before.
  useWork.setState({ listed: true, sessions: [] });
  open();
  await settle();
  act(() => useData.setState({ spaces: [demo], read: true }));
  await settle();
  expect(Object.values(useDrafts.getState().drafts).map((d) => d.text)).toEqual(["Look at this"]);
});

it("shows the flows in the worktrees of a folder that is not found", () => {
  const session = { id: "s", kind: "agent", title: "Fix the login", harness: "codex", state: "idle", space: "/home/.atelier/worktrees/shop/side", createdAt: 1, updatedAt: 1 } as unknown as Session;
  useData.setState({ spaces: [demo], lost: [{ path: "/code/shop", listed: true, trees: ["/home/.atelier/worktrees/shop/side"] }] });
  useWork.setState({ listed: true, sessions: [session] });
  render(<MemoryRouter><Sidebar /></MemoryRouter>);
  screen.getByText("shop");
  expect(screen.queryByText("Fix the login")).not.toBeNull();
});
