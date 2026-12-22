import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { findIn, goTo } from "@/features/work/Find";
import { useLayout } from "@/features/work/layout";
import { reopen, shut } from "@/features/work/Panes";
import { more, useWork } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";

const { findInChat } = vi.hoisted(() => ({ findInChat: vi.fn() }));

vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (name === "findInChat" ? findInChat : () => Promise.resolve(name === "files" ? { files: [] } : [])) }),
}));
vi.mock("@/features/work/store", async (real) => ({ ...(await real<object>()), more: vi.fn() }));

const detail = {
  id: "c", kind: "agent", space: "/demo", state: "idle", title: "Count", harness: "codex", level: "ask", options: [], commands: [],
  images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
} as unknown as ChatDetail;
const said = (from: number, to: number) => Array.from({ length: to - from }, (_, n): Item =>
  ({ id: `u${from + n}`, at: n, kind: "user", text: `message ${from + n}`, files: [], images: [] }));

const marked = new Map<string, unknown>();
beforeEach(() => {
  marked.clear();
  findInChat.mockReset().mockResolvedValue([
    { id: "u3", mine: true, at: 1, text: "message 3" }, { id: "u60", mine: true, at: 1, text: "message 60" }, { id: "u98", mine: true, at: 1, text: "message 98" },
  ]);
  vi.mocked(more).mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("CSS", { escape: String, highlights: marked });
  vi.stubGlobal("Highlight", class { constructor(readonly range: Range) {} });
  Range.prototype.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  useLayout.setState({ space: "/demo", desks: {} });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
  // The page has the last fifty of a hundred messages, and draws thirty.
  useWork.setState({ link: "open", listed: true, sessions: [detail], gone: [], chats: { c: { items: said(50, 100), detail, earlier: 50, before: "u49" } } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const found = () => (marked.get("found") as { range: Range } | undefined)?.range.toString();

describe("finding a message", () => {
  const start = async () => {
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    act(() => findIn("c"));
    await screen.findByText("3 of 3");
    return screen.getByLabelText("Words to find");
  };

  it("lists what the person wrote, and finds words in the rest", async () => {
    const box = await start();
    expect(findInChat).toHaveBeenLastCalledWith("c", "");
    expect(screen.getByLabelText("Your messages").querySelectorAll("li")).toHaveLength(3);
    fireEvent.change(box, { target: { value: "MESSAGE" } });
    await screen.findByLabelText("Messages found");
    await waitFor(() => expect(findInChat).toHaveBeenLastCalledWith("c", "MESSAGE"));
    // The last one first, then the ones before it.
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(found()).toBe("message"));
    expect(screen.queryByLabelText("Messages found")).toBeNull();
    expect(screen.queryByText("message 60")).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText("message 60");
    expect(screen.getByText("2 of 3")).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("search")).toBeNull();
    expect(found()).toBeUndefined();
  });

  it("asks for the part that is not on the page yet", async () => {
    await start();
    fireEvent.click(screen.getByText("message 3"));
    expect(more).toHaveBeenCalledWith("c", "u3");
    act(() => useWork.setState((s) => ({ chats: { c: { ...s.chats.c, items: [...said(3, 50), ...s.chats.c.items], earlier: 3 } } })));
    await screen.findByText("message 3");
    vi.mocked(more).mockReset();
    act(() => useWork.setState((s) => ({ chats: { c: { ...s.chats.c } } })));
    expect(more).not.toHaveBeenCalledWith("c", "u3");
  });

  it("lets go of one that is no longer there", () => {
    useWork.setState((s) => ({ chats: { c: { ...s.chats.c, earlier: 0 } } }));
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    act(() => goTo("c", "gone", "x"));
    expect(more).not.toHaveBeenCalled();
    expect(screen.getByText("message 99")).toBeTruthy();
  });
});

describe("a closed tab", () => {
  it("opens again, unless what it showed is gone", async () => {
    const { show } = useLayout.getState();
    const refs = () => useLayout.getState().desks["/demo"].tabs.map((t) => (t.root as unknown as { view: { ref: string } }).view.ref);
    const last = () => useLayout.getState().desks["/demo"].tabs.at(-1)!.root as never;
    show("/demo", { kind: "file", ref: "a.py" });
    await shut("/demo", last());
    show("/demo", { kind: "chat", ref: "c" });
    await shut("/demo", last());
    show("/demo", { kind: "chat", ref: "deleted" });
    await shut("/demo", last());
    reopen();
    expect(refs()).toEqual(["c"]);
    reopen();
    expect(refs()).toEqual(["c", "a.py"]);
    reopen();
    expect(refs()).toHaveLength(2);
  });
});
