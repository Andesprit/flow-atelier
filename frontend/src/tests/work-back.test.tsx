import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { ThemeProvider } from "@/context/ThemeContext";
import { open } from "@/features/work/actions";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { useWork } from "@/features/work/store";
import type { Session } from "@/features/work/types";
import Workspace from "@/features/work/Workspace";

// The history of a browser, which a memory router leaves out.
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => () => Promise.resolve(
    name === "spaces" ? { spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }] }
      : name === "files" ? { files: [] } : ["agents", "workflows", "editors"].includes(name) ? [] : {}) }),
}));

const flow = (id: string, over: Partial<Session> = {}): Session => ({
  id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", createdAt: 1, updatedAt: 1, ...over,
});
const wait = (ms = 200) => new Promise<void>((done) => setTimeout(done, ms));
const list = () => screen.getByRole("navigation", { name: "Folders and flows", hidden: true });
const path = () => window.location.pathname;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

async function start(...sessions: Session[]) {
  useWork.setState({ sessions });
  window.history.pushState(null, "", "/elsewhere");
  window.history.pushState(null, "", "/work");
  const router = createBrowserRouter([{ path: "/work/*", element: <Workspace /> }, { path: "*", element: <p>Elsewhere</p> }]);
  render(<ThemeProvider><RouterProvider router={router} /></ThemeProvider>);
  await screen.findByRole("heading", { name: "Flows" });
  return () => ({ page: path(), route: router.state.location.pathname });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  vi.stubGlobal("WebSocket", class { static OPEN = 1; static CONNECTING = 0; readyState = 1; send() {} close() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useLayout.setState({ space: "/demo", desks: {}, folded: [] });
  useData.setState({ spaces: null, files: {}, workflows: {} });
  useWork.setState({ link: "open", listed: true, chats: {}, gone: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("one Back leaves a flow that was opened from the archive", async () => {
  const at = await start(flow("a"), flow("old", { archived: true }));
  fireEvent.click(within(list()).getByText("Archived"));
  await wait();
  fireEvent.click(within(list()).getByText("Flow old"));
  await waitFor(() => expect(at().route).toBe("/work/open"));
  await wait();
  press("Back");
  await waitFor(() => expect(at()).toEqual({ page: "/work", route: "/work" }));
});

it("closing a flow leads to what was there before it", async () => {
  const at = await start(flow("a"), flow("b"));
  fireEvent.click(within(list()).getByText("Flow a"));
  await wait();
  window.history.back();
  await waitFor(() => expect(at().route).toBe("/work"));
  fireEvent.click(within(list()).getByText("Flow b"));
  await wait();
  press("More");
  await wait();
  press(/^Close this/);
  await waitFor(() => expect(at()).toEqual({ page: "/work", route: "/work" }));
});

it("Back closes the box for a new name, and one more leaves the flow", async () => {
  const at = await start(flow("a"));
  fireEvent.click(within(list()).getByText("Flow a"));
  await wait();
  press("More");
  await wait();
  press("Rename");
  await screen.findByRole("textbox", { name: "New name" });
  await wait();
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "New name" })).toBeNull());
  await wait();
  press("Back");
  await waitFor(() => expect(at()).toEqual({ page: "/work", route: "/work" }));
});

it("what is in front already adds no step", async () => {
  const at = await start(flow("a"));
  fireEvent.click(within(list()).getByText("Flow a"));
  await wait();
  open("/demo", { kind: "chat", ref: "a" });
  open("/demo", { kind: "chat", ref: "a" });
  await wait();
  press("Back");
  await waitFor(() => expect(at()).toEqual({ page: "/work", route: "/work" }));
});

it("Back closes a menu and keeps the chosen flows", async () => {
  await start(flow("a"), flow("b"));
  press("More for Flow a");
  await wait();
  press("Choose several");
  await wait();
  fireEvent.click(within(list()).getByText("Flow b"));
  await wait();
  press("More for Flow b");
  await wait();
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await wait();
  expect(screen.queryByRole("toolbar")?.textContent).toMatch(/^2/);
});
