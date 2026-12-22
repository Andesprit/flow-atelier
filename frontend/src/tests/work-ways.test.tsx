import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { LiveRunsProvider } from "@/context/LiveRunsContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { openFile, showSession } from "@/features/work/actions";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { connect, useWork } from "@/features/work/store";
import { setUnsaved } from "@/features/work/unsaved";
import type { Session } from "@/features/work/types";
import Workspace from "@/features/work/Workspace";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], spaces: { spaces: [] as unknown[] } }));
vi.mock("@/features/work/api", () => {
  const answers: Record<string, () => unknown> = {
    spaces: () => calls.spaces, files: () => ({ files: [], truncated: false }), agents: () => [{ id: "codex", available: true, installed: true }], workflows: () => [], editors: () => [],
    changes: () => ({ repos: ["."], repo: ".", base: "main", branch: null, files: [] }), newChat: () => ({ id: "new", kind: "agent", space: "/demo", state: "idle", title: "New flow" }),
    phone: () => ({ on: false, port: null, tailscale: false, addresses: [], devices: [] }), atLogin: () => ({ supported: false, on: false }), pullRequest: () => ({ pullRequest: null }),
  };
  return { reason: String, api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => { calls.list.push([name, ...args]); return Promise.resolve(answers[name]?.() ?? {}); } }) };
});
vi.mock("@/features/work/FilePane", () => ({ default: ({ path }: { path: string }) => <p>File {path}</p> }));
const flow = (id: string, over: Partial<Session> = {}): Session => ({ id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", createdAt: 1, updatedAt: 1, ...over });
class Socket {
  static OPEN = 1; static CONNECTING = 0; static all: Socket[] = [];
  readyState = 1; sent: { type: string }[] = [];
  onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void;
  constructor() { Socket.all.push(this); }
  send(text: string) { this.sent.push(JSON.parse(text) as { type: string }); }
  close() { this.readyState = 3; }
}
let phone = true;
beforeEach(() => {
  Socket.all = []; calls.list = []; phone = true;
  calls.spaces = { spaces: [{ path: "/first", name: "first", branch: "main", git: true, home: false, worktrees: [] }, { path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }] };
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useLayout.setState({ space: "/demo", desks: {}, folded: [] });
  useData.setState({ spaces: null, read: false, files: {}, workflows: {} });
  useWork.setState({ link: "open", listed: true, sessions: [flow("a"), flow("b"), flow("z", { space: "/first" })], chats: {}, gone: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const start = async (at = "/work") => {
  const router = createMemoryRouter([{ path: "/work/*", element: <LiveRunsProvider><Workspace /></LiveRunsProvider> }], { initialEntries: [at] });
  render(<ThemeProvider><RouterProvider router={router} /></ThemeProvider>);
  await screen.findByRole("navigation", { name: "Folders and flows" });
  await waitFor(() => expect(useData.getState().read).toBe(true));
  return router;
};

it("opens a flow in a worktree that is newer than the list of folders", async () => {
  await start();
  await act(async () => { await showSession(flow("z", { space: "/first" })); });
  await act(async () => { await showSession(flow("a")); });
  const sub = flow("sub", { space: "/demo-worktree", parent: "a", title: "Subflow" });
  act(() => useWork.setState((s) => ({ sessions: [...s.sessions, sub] })));
  calls.spaces.spaces.push({ path: "/demo-worktree", name: "worktree", branch: "side", git: true, home: false, worktrees: [] });
  await act(async () => { await showSession(sub); });
  expect(useLayout.getState().space).toBe("/demo-worktree");
  await screen.findByRole("button", { name: /Subflow/ });
  act(() => useLayout.getState().setSpace("/gone"));
  await waitFor(() => expect(useLayout.getState().space).toBe("/first"));
});

it("opens a flow from its notice once the list has it", async () => {
  const router = await start();
  await act(() => router.navigate("/work/flow/fresh"));
  expect(router.state.location.pathname).toBe("/work");
  act(() => useWork.setState((s) => ({ sessions: [...s.sessions, flow("fresh")] })));
  await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
  await screen.findByRole("button", { name: /Flow fresh/ });
});

it("closes the drawer with Back, and comes back to it from a file", async () => {
  const router = await start();
  fireEvent.click(within(screen.getByRole("navigation", { name: "Folders and flows" })).getByText("Flow a"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
  fireEvent.click(screen.getByRole("button", { name: "Changes" }));
  await screen.findByRole("dialog", { name: "Changes" });
  await act(() => router.navigate(-1));
  expect(router.state.location.pathname).toBe("/work/open");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Changes" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Changes" }));
  await screen.findByRole("dialog", { name: "Changes" });
  act(() => openFile("/demo", "app.py"));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Changes" })).toBeNull());
  await screen.findByRole("button", { name: /app.py/ });
  await act(() => router.navigate(-1));
  await screen.findByRole("dialog", { name: "Changes" });
});

const withFlow = async () => {
  phone = false;
  const detail = { ...flow("a"), level: "ask", options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null };
  useWork.setState({ chats: { a: { detail, items: [{ id: "u", at: 1, kind: "user", text: "Hi", files: [], images: [] }], earlier: 0 } } as never });
  await start();
  await act(async () => { await showSession(flow("a")); });
  return screen.findByRole("textbox", { name: /^Message to/ });
};
it("opens a new flow with Option+N, unless it begins an ñ in a text", async () => {
  const box = await withFlow();
  box.focus();
  fireEvent.change(box, { target: { value: "El a" } });
  expect(fireEvent.keyDown(box, { code: "KeyN", key: "Dead", altKey: true })).toBe(true);
  fireEvent.change(box, { target: { value: "" } });
  expect(calls.list.some(([name]) => name === "newChat")).toBe(false);
  expect(fireEvent.keyDown(box, { code: "KeyN", key: "Dead", altKey: true })).toBe(false);
  await waitFor(() => expect(calls.list.some(([name]) => name === "newChat")).toBe(true));
});
it("leaves the euro sign to the message", async () => {
  const box = await withFlow();
  box.focus();
  expect(fireEvent.keyDown(box, { code: "KeyE", key: "€", altKey: true })).toBe(true);
});

it("shows how to pair a phone in a narrow window too", async () => {
  await start();
  fireEvent.click(screen.getByRole("button", { name: "Find anything" }));
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "Use on your phone" } });
  fireEvent.click(screen.getByRole("option", { name: /^Use on your phone/ }));
  await screen.findByRole("dialog", { name: /phone/i });
});

it("says that a result was looked at once the connection is back", async () => {
  const leave = connect();
  phone = false;
  useWork.setState({ sessions: [flow("a", { state: "done" })], chats: { a: { detail: { ...flow("a"), level: "ask", options: [], commands: [], queue: [] }, items: [{ id: "u", at: 1, kind: "user", text: "Hi", files: [], images: [] }] } } as never });
  Socket.all[0].readyState = 3;
  await start();
  await act(async () => { await showSession(flow("a")); });
  await screen.findByRole("textbox", { name: /^Message to/ });
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  const second = Socket.all[Socket.all.length - 1];
  expect(Socket.all.length).toBeGreaterThan(1);
  await act(async () => { second.onopen!(); second.onmessage!({ data: JSON.stringify({ type: "sessions", sessions: [flow("a", { state: "done" })] }) }); });
  const seen = second.sent.filter((m) => m.type === "seen").length;
  expect(seen).toBe(1);
  leave();
});

it("stays at an unsaved file that is not closed after all", async () => {
  vi.stubGlobal("confirm", () => false);
  const router = await start();
  act(() => { setUnsaved("/demo\napp.py", { text: "mine", saved: { text: "", digest: null, crlf: false } }); openFile("/demo", "app.py"); });
  await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("button", { name: /^Close this/ }));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(router.state.location.pathname).toBe("/work/open");
  expect(useLayout.getState().desks["/demo"].tabs).toHaveLength(1);
});

it("keeps what two tabs of the browser write", async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  Object.defineProperty(window, "localStorage", { configurable: true, value: globalThis.localStorage });
  const load = async () => { vi.resetModules(); return import("@/features/work/actions"); };
  const one = await load();
  const two = await load();
  expect(one.useDrafts).not.toBe(two.useDrafts);
  one.setDraft("x", { text: "An hour of writing" });
  window.dispatchEvent(new StorageEvent("storage", { key: "atelier.work.drafts" }));
  two.setDraft("y", { text: "k" });
  const again = await load();
  expect(again.useDrafts.getState().drafts.x.text).toBe("An hour of writing");
  expect(again.useDrafts.getState().drafts.y.text).toBe("k");
});
