import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/context/ThemeContext";
import { useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { Sidebar } from "@/features/work/Sidebar";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "copyChat" ? { id: "side", kind: "agent", space: "/demo", state: "idle", title: "New flow" }
      : name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name);

const flow = (id: string, over: Partial<Session> = {}): Session =>
  ({ id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", createdAt: 1, updatedAt: 1, ...over });
const show = (sessions: Session[]) => {
  useWork.setState({ link: "open", listed: true, sessions, chats: {}, gone: [] });
  render(<ThemeProvider><MemoryRouter><Sidebar /><Toaster /></MemoryRouter></ThemeProvider>);
};
const choose = (title: string, item: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name: `More for ${title}` }));
  fireEvent.click(screen.getByRole("button", { name: item }));
};

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useLayout.setState({ space: "/demo", desks: {}, folded: [] });
  useDrafts.setState({ drafts: {} });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the list of flows", () => {
  it("keeps a pinned flow at the top, and only there", () => {
    show([flow("a"), flow("b", { pinned: true }), flow("b1", { parent: "b", state: "working" })]);
    const pinned = screen.getByRole("region", { name: "Pinned" });
    within(pinned).getByText("Flow b");
    within(pinned).getByText("Flow b1");
    expect(screen.getAllByText("Flow b")).toHaveLength(1);
    choose("Flow a", "Pin to the top");
    choose("Flow b", "Unpin");
    expect(called("changeChat")).toEqual([["changeChat", "a", { pinned: true }], ["changeChat", "b", { pinned: false }]]);
  });

  it("takes a flow back out of the archive", async () => {
    show([flow("a")]);
    choose("Flow a", "Archive");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(called("changeChat")).toEqual([
      ["changeChat", "a", { archived: true }], ["changeChat", "a", { archived: false }],
    ]));
  });

  it("says what goes on now, and leads to it", () => {
    show([flow("a", { state: "blocked", line: "May I?" }), flow("b", { state: "working" }), flow("c")]);
    fireEvent.click(screen.getByRole("button", { name: "1 to look at · 1 working" }));
    const now = screen.getByRole("dialog", { name: "Now" });
    expect(within(now).getAllByRole("button").map((b) => b.textContent)).toEqual(["Flow ademo · May I?", "Flow bdemo"]);
    fireEvent.click(within(now).getByText("Flow b"));
    expect(useLayout.getState().desks["/demo"].tabs).toHaveLength(1);
  });
});

describe("words selected in a flow", () => {
  const chat: ChatDetail = {
    ...flow("c"), options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
  };
  const select = async (text: string) => {
    useWork.setState({ link: "open", listed: true, sessions: [chat], gone: [], chats: { c: { detail: chat, items: [
      { id: "u", at: 0, kind: "user", text: "Why?", files: [], images: [] }, { id: "a", at: 1, kind: "assistant", text },
    ] } } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    Range.prototype.getClientRects = () => [{ bottom: 10, right: 100 }] as unknown as DOMRectList;
    act(() => { window.getSelection()!.selectAllChildren(screen.getByText(text)); document.dispatchEvent(new Event("selectionchange")); });
    return screen.findByRole("toolbar", { name: "Selected text" });
  };

  it("go into the answer as a quote", async () => {
    fireEvent.click(within(await select("It rounds up.")).getByRole("button", { name: "Answer this" }));
    expect(useDrafts.getState().drafts.c.text).toBe("> It rounds up.\n\n");
    expect(screen.queryByRole("toolbar", { name: "Selected text" })).toBeNull();
  });

  it("go to a subflow that knows this flow", async () => {
    fireEvent.click(within(await select("It rounds up.")).getByRole("button", { name: "Ask on the side" }));
    await waitFor(() => expect(useDrafts.getState().drafts.side?.text).toBe("> It rounds up.\n\n"));
    expect(called("copyChat")).toEqual([["copyChat", "c", undefined, true]]);
  });
});
