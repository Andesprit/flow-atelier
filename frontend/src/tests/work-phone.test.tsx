import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { LiveRunsProvider } from "@/context/LiveRunsContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { openFile, useDrafts } from "@/features/work/actions";
import { useData } from "@/features/work/data";
import { useKeys } from "@/features/work/keys";
import { useLayout } from "@/features/work/layout";
import { current } from "@/features/work/Phone";
import PhoneDialog from "@/features/work/PhoneDialog";
import { connect, useWork } from "@/features/work/store";
import type { Session } from "@/features/work/types";
import Workspace from "@/features/work/Workspace";

const server = vi.hoisted(() => ({
  phone: { on: true, port: 8470, tailscale: false, addresses: [] as unknown[], devices: [] as unknown[] },
  turned: [] as boolean[],
  login: { supported: false, on: false },
}));
vi.mock("@/features/work/api", () => {
  const spaces = { spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }] };
  const answers: Record<string, () => unknown> = {
    spaces: () => spaces, files: () => ({ files: [], truncated: false }), agents: () => [], workflows: () => [], editors: () => [],
    phone: () => server.phone, atLogin: () => server.login, phoneCode: () => ({ code: "ABCD2345", until: Date.now() / 1000 + 600 }),
  };
  return {
    reason: String,
    api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
      if (name === "setAtLogin") return Promise.resolve({ supported: true, on: args[0] });
      if (name === "setPhone") server.phone = { ...server.phone, on: args[0] as boolean };
      return Promise.resolve(name === "setPhone" ? server.phone : answers[name]?.() ?? {});
    } }),
  };
});
vi.mock("@/features/work/FilePane", () => ({ default: ({ path }: { path: string }) => <p>File {path}</p> }));

const flow = (id: string, over: Partial<Session> = {}): Session => ({
  id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", createdAt: 1, updatedAt: 1, ...over,
});

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static all: Socket[] = [];
  readyState = 1;
  sent: { type: string }[] = [];
  onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void;
  constructor() { Socket.all.push(this); }
  send(text: string) { this.sent.push(JSON.parse(text) as { type: string }); }
  close() { this.readyState = 3; }
}

beforeEach(() => {
  Socket.all = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useLayout.setState({ space: "/demo", desks: {}, folded: [] });
  useData.setState({ spaces: null, files: {}, workflows: {} });
  useWork.setState({ link: "open", listed: true, sessions: [flow("a", { line: "It adds up now." }), flow("b")], chats: {}, gone: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("on a phone", () => {
  const start = async (at = "/work") => {
    const router = createMemoryRouter([{ path: "/work/*", element: <LiveRunsProvider><Workspace /></LiveRunsProvider> }], { initialEntries: [at] });
    render(<ThemeProvider><RouterProvider router={router} /></ThemeProvider>);
    await screen.findByRole("heading", { name: "Flows" });
    return router;
  };
  const list = () => screen.getByRole("navigation", { name: "Folders and flows" });

  it("the list leads to one open thing, and Back retraces the steps", async () => {
    const router = await start();
    within(list()).getByText("It adds up now.");
    fireEvent.click(within(list()).getByText("Flow a"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
    await screen.findByRole("button", { name: /Flow a ?demo · main$/ });
    act(() => openFile("/demo", "app.py"));
    await screen.findByText("File app.py");
    await act(() => router.navigate(-1));
    // The flow again, not the list.
    expect(router.state.location.pathname).toBe("/work/open");
    screen.getByRole("button", { name: /Flow a ?demo · main$/ });
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/work");
  });

  it("a notice opens its flow", async () => {
    const router = await start("/work/flow/b");
    await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
    await screen.findByRole("button", { name: /Flow b ?demo · main$/ });
  });

  it("a link writes a message in a new flow, and does not send it", async () => {
    useWork.setState({ sessions: [flow("n", { title: "New flow" })] });
    const router = await start(`/work/new?text=${encodeURIComponent("Fix\u200b the login")}&url=https://example.com/1&folder=demo`);
    await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
    await waitFor(() => expect(useDrafts.getState().drafts.n?.text).toBe("Fix the login\nhttps://example.com/1"));
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/work");
  });

  it("the last thing closed leads back to the list", async () => {
    const router = await start();
    fireEvent.click(within(list()).getByText("Flow a"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/work/open"));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: /^Close this/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/work"));
  });
});

describe("what goes on now", () => {
  const names = (sessions: Session[]) => current(sessions).map((s) => `${s.id} ${s.state}`);
  it("has what needs the person first, and subflows only when they do", () => {
    expect(names([
      flow("a", { state: "working" }), flow("b"), flow("c", { state: "done" }), flow("d", { state: "blocked" }),
      flow("a1", { parent: "a", state: "working" }), flow("a2", { parent: "a", state: "blocked" }),
      flow("e", { state: "done", archived: true }),
    ])).toEqual(["d blocked", "a2 blocked", "c done", "a working"]);
  });
  it("says that a flow works while its subflows do", () => {
    expect(names([flow("a"), flow("b", { parent: "a" }), flow("c", { parent: "b", state: "working" })])).toEqual(["a working"]);
  });
});

it("a connection that died while the phone slept is opened again at once", () => {
  vi.useFakeTimers();
  const leave = connect();
  const [first] = Socket.all;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(first.sent).toEqual([{ type: "ping" }]);
  first.onmessage!({ data: '{"type":"pong"}' });
  vi.advanceTimersByTime(5000);
  expect(Socket.all).toHaveLength(1);
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(5000);
  expect(Socket.all).toHaveLength(2);
  leave();
});

describe("pairing", () => {
  it("shows a code for each address, and says when a phone came", async () => {
    server.phone = { ...server.phone, on: false, addresses: [
      { url: "http://mac.local:8470", where: "name", secure: false }, { url: "http://10.0.0.2:8470", where: "network", secure: false },
    ] };
    render(<PhoneDialog onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on phone access" }));
    await screen.findByText("ABCD 2345");
    const picture = () => screen.getByRole("img", { name: /^QR code/ }).innerHTML;
    const first = picture();
    fireEvent.click(screen.getByRole("radio", { name: /by number/ }));
    expect(picture()).not.toBe(first);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await screen.findByRole("button", { name: "Turn on phone access" });
  });

  it("starts Atelier at sign-in, where the computer can", async () => {
    server.login = { supported: false, on: false };
    const { unmount } = render(<PhoneDialog onClose={() => {}} />);
    await screen.findByRole("button", { name: "Turn on phone access" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    unmount();
    server.login = { supported: true, on: false };
    render(<PhoneDialog onClose={() => {}} />);
    const box = await screen.findByRole<HTMLInputElement>("checkbox", { name: /^Start Atelier when I sign in/ });
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(box.checked).toBe(true));
  });
});

describe("with a keyboard", () => {
  const press = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { code, key: code, ...init });

  it("goes through the list, and has keys for what a flow offers", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const detail = { ...flow("b"), level: "ask", options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null };
    useWork.setState({ chats: { b: { detail, items: [{ id: "u", at: 1, kind: "user", text: "Hi", files: [], images: [] }], earlier: 0 } } as never });
    const router = createMemoryRouter([{ path: "/work/*", element: <LiveRunsProvider><Workspace /></LiveRunsProvider> }], { initialEntries: ["/work"] });
    render(<ThemeProvider><RouterProvider router={router} /></ThemeProvider>);
    await screen.findByRole("navigation", { name: "Folders and flows" });
    const shown = () => screen.queryAllByRole("tab", { selected: true }).map((tab) => tab.textContent);
    press("KeyJ", { altKey: true });
    await waitFor(() => expect(shown()).toEqual(["Flow a"]));
    press("KeyJ", { altKey: true });
    await waitFor(() => expect(shown()).toEqual(["Flow b"]));
    // The last one stays.
    press("KeyJ", { altKey: true });
    expect(shown()).toEqual(["Flow b"]);
    await screen.findByRole("textbox", { name: /^Message/ });
    press("KeyP", { altKey: true });
    fireEvent.keyDown(await screen.findByRole("dialog", { name: "Permissions" }), { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Permissions" })).toBeNull());
    // Other keys, once a person chose them.
    act(() => useKeys.setState({ own: { "Alt+K": "Mod+Y" } }));
    press("KeyK", { altKey: true });
    expect(shown()).toEqual(["Flow b"]);
    press("KeyY", { ctrlKey: true });
    await waitFor(() => expect(shown()).toEqual(["Flow a"]));
    act(() => useKeys.setState({ own: {} }));
  });
});
