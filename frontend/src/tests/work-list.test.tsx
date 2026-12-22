import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/context/ThemeContext";
import { openWorkflow, useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { Sidebar } from "@/features/work/Sidebar";
import { LostDialog, SettingsDialog } from "@/features/work/dialogs";
import { IssuesDialog } from "@/features/work/Issues";
import { SnoozeDialog } from "@/features/work/Snooze";
import { nextWaiting } from "@/features/work/attention";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], runs: [] as string[], lost: [] as unknown[] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "copyChat" ? { id: "side", kind: "agent", space: "/demo", state: "idle", title: "New flow" }
      : name === "atLogin" ? { supported: false, on: false }
      : name === "tools" ? { servers: [], found: [{ name: "docs", harness: "codex", agent: "Codex", about: "https://docs.example.com" }] }
      : name === "takeTools" ? { servers: [{ name: "docs", about: "https://docs.example.com", on: true, missing: [] }], found: [] }
      : name === "addTools" ? { servers: [{ name: "one", about: "npx one", on: true, missing: [] }], found: [], added: ["one"] }
      : name === "tryTools" ? { tools: ["greet", "wave"] }
      : name === "settings" ? { archiveAfter: 14, keepAwake: true, canStayAwake: true }
      : name === "changeSettings" ? { archiveAfter: null, keepAwake: true, canStayAwake: true, ...args[0] as object }
      : name === "issues" ? [{ number: 7, title: "It rounds up", kind: "issue" }, { number: 9, title: "Round half up", kind: "pr" }]
      : name === "checkOut" ? { path: "/trees/pr-9", branch: "round", stranger: calls.runs.length > 0, runs: calls.runs }
      : name === "newChat" ? { id: "new", kind: "agent", state: "idle", title: "New flow", ...args[0] as object }
      : name === "spaces" ? { spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], lost: calls.lost }
      : name === "pastSpaces" ? ["/code/shop", "/code/api", "/old/shop"] : name === "addSpace" ? { path: args[0] }
      : name === "folders" ? { path: "/new/shop", parent: "/new", folders: [] }
      : name === "foundSpace" ? { path: args[1] }
      : name === "agents" ? [{ id: "codex", available: true, installed: true }]
      : name === "files" ? { files: [] } : name === "limits" || name === "workflows" ? [] : {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name);

const flow = (id: string, over: Partial<Session> = {}): Session =>
  ({ id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", createdAt: 1, updatedAt: 1, ...over });
const show = (sessions: Session[]) => {
  useWork.setState({ link: "open", listed: true, sessions, chats: {}, gone: [] });
  render(<ThemeProvider><MemoryRouter><Sidebar /><LostDialog /><SnoozeDialog /><SettingsDialog /><IssuesDialog /><Toaster /></MemoryRouter></ThemeProvider>);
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

it("offers the folders where someone worked before", async () => {
  show([flow("a")]);
  fireEvent.click(screen.getByRole("button", { name: "Add another folder" }));
  await screen.findByRole("button", { name: "api" });
  screen.getByRole("button", { name: "shop in old" });
  fireEvent.click(screen.getByRole("button", { name: "shop in code" }));
  await waitFor(() => expect(called("addSpace")).toEqual([["addSpace", "/code/shop", undefined]]));
});

it("adds the folder that is written in the box", async () => {
  show([flow("a")]);
  fireEvent.click(screen.getByRole("button", { name: "Add another folder" }));
  await screen.findByRole("button", { name: "Add shop" });
  fireEvent.change(screen.getByRole("textbox", { name: "Folder" }), { target: { value: "/code/other/" } });
  fireEvent.click(screen.getByRole("button", { name: "Add other" }));
  await waitFor(() => expect(called("addSpace")).toEqual([["addSpace", "/code/other", undefined]]));
});

describe("a folder that is not where it was", () => {
  const lost = [{ path: "/old/shop", listed: true }];
  beforeEach(() => { calls.lost = lost; useData.setState({ lost }); });
  afterEach(() => { calls.lost = []; useData.setState({ lost: [] }); });

  it("asks where it is now when one of its flows is opened", async () => {
    show([flow("a", { space: "/old/shop" })]);
    const group = screen.getByRole("region", { name: "shop" });
    fireEvent.click(within(group).getByText("Flow a"));
    const dialog = await screen.findByRole("dialog", { name: "Where is shop now?" });
    expect(useLayout.getState().space).toBe("/demo");
    expect(called("folders")[0]).toEqual(["folders", "/old"]);
    fireEvent.click(await within(dialog).findByRole("button", { name: "It is shop" }));
    await waitFor(() => expect(called("foundSpace")).toEqual([["foundSpace", "/old/shop", "/new/shop"]]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("can leave the list, with its flows in the archive", async () => {
    show([flow("a", { space: "/old/shop" })]);
    choose("shop", /Remove from the list/);
    await waitFor(() => expect(called("changeChat")).toEqual([["changeChat", "a", { archived: true }]]));
    expect(called("removeSpace")).toEqual([["removeSpace", "/old/shop"]]);
  });
});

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

  it("opens a flow's menu with a right click on it, once", () => {
    show([flow("a")]);
    fireEvent.contextMenu(screen.getByText("Flow a"));
    const pin = screen.getByRole("button", { name: "Pin to the top" });
    fireEvent.contextMenu(pin);  // The menu comes from the row, but is not in it.
    screen.getByRole("button", { name: "Pin to the top" });
  });

  it("does one thing with several flows", async () => {
    show([flow("a"), flow("b"), flow("c"), flow("d", { parent: "b" }), flow("e")]);
    const row = (id: string) => screen.getByRole("button", { name: new RegExp(`Flow ${id}`), description: `Flow ${id}` });
    // They are listed from a to e, with d folded away under b.
    fireEvent.click(row("a"), { metaKey: true });
    fireEvent.click(row("c"), { shiftKey: true });
    const bar = screen.getByRole("toolbar", { name: "Chosen flows" });
    expect(bar.textContent).toBe("3 flows chosen");
    expect(called("changeChat")).toEqual([]);
    expect(useLayout.getState().desks).toEqual({});

    fireEvent.click(within(bar).getByRole("button", { name: "Archive them" }));
    expect(called("changeChat").map((c) => c.slice(1))).toEqual(["a", "b", "c"].map((id) => [id, { archived: true }]));
    expect(screen.queryByRole("toolbar")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(called("changeChat").slice(3).map((c) => c.slice(1))).toEqual(["a", "b", "c"].map((id) => [id, { archived: false }]));

    // A subflow goes with its flow, and is not deleted a second time.
    fireEvent.click(screen.getByRole("button", { name: "Show 1 subflow" }));
    fireEvent.click(row("b"), { metaKey: true });
    fireEvent.click(row("d"), { metaKey: true });
    fireEvent.click(row("e"), { metaKey: true });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete them" }));
    expect(confirm).toHaveBeenCalledWith("Delete 2 flows and their subflow? This cannot be undone.");
    await waitFor(() => expect(called("deleteChat").map((c) => c[1])).toEqual(["b", "e"]));

    // A plain click opens a flow, and ends the choice.
    fireEvent.click(row("a"), { metaKey: true });
    fireEvent.click(row("c"));
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(useLayout.getState().desks["/demo"].tabs).toHaveLength(1);
  });

  it("goes back to the open flows with one that is written in", () => {
    show([flow("a", { archived: true }), flow("b")]);
    fireEvent.click(screen.getByRole("button", { name: "Archived" }));
    fireEvent.click(screen.getByText("Flow a"));
    screen.getByRole("button", { name: "Back to the open ones" });
    act(() => useWork.setState({ sessions: [flow("a", { state: "working" }), flow("b")] }));
    expect(screen.queryByRole("button", { name: "Back to the open ones" })).toBeNull();
    screen.getByText("Flow b");
  });

  it("marks all that is new as read", () => {
    show([flow("a", { state: "done" }), flow("b", { state: "failed" })]);
    fireEvent.click(screen.getByRole("button", { name: "2 to see" }));
    screen.getByRole("button", { name: "Mark all as read" });
  });

  it("takes files dropped on a flow", async () => {
    show([flow("a"), flow("r", { kind: "run" })]);
    const files = [new File(["x"], "notes.txt")];
    const row = (id: string) => document.querySelector(`[data-session=${id}]`)!;
    expect(fireEvent.dragOver(row("r"), { dataTransfer: { types: ["Files"], files } })).toBe(true);
    expect(fireEvent.dragOver(row("a"), { dataTransfer: { types: ["Files"], files } })).toBe(false);
    fireEvent.drop(row("a"), { dataTransfer: { types: ["Files"], files } });
    await waitFor(() => expect(useDrafts.getState().drafts.a.attached).toHaveLength(1));
    expect(called("attach")[0][1]).toBe(files[0]);
    expect(useLayout.getState().desks["/demo"].tabs).toHaveLength(1);
  });

  it("keeps a flow whose worktree was deleted, and makes the worktree again to show it", async () => {
    show([flow("a"), flow("t", { space: "/trees/one", was: "/demo", archived: true })]);
    fireEvent.click(screen.getByRole("button", { name: "Archived" }));
    fireEvent.click(screen.getByText("Flow t"));
    await waitFor(() => expect(useLayout.getState().space).toBe("/trees/one"));
    expect(called("bringFolder")).toEqual([["bringFolder", "t"]]);
    expect(useLayout.getState().desks["/trees/one"].tabs).toHaveLength(1);
  });

  it("looks at a workflow again without one more empty flow", async () => {
    show([flow("a")]);
    await openWorkflow("/demo", "ship");
    await openWorkflow("/demo", "ship");
    expect(called("newChat")).toHaveLength(1);
    await openWorkflow("/demo", "other");
    expect(called("newChat")).toHaveLength(2);
  });

  it("takes a flow back out of the archive", async () => {
    show([flow("a")]);
    choose("Flow a", "Archive");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(called("changeChat")).toEqual([
      ["changeChat", "a", { archived: true }], ["changeChat", "a", { archived: false }],
    ]));
  });

  it("snoozes a flow, and keeps it and its subflows apart until then", async () => {
    show([flow("a"), flow("b", { snoozed: 4102444800, state: "done" }), flow("b1", { parent: "b", state: "failed" })]);
    expect(screen.queryByText("Flow b")).toBeNull();
    expect(screen.queryByText("Flow b1")).toBeNull();
    // Nothing of it asks for a look.
    expect(screen.queryByRole("button", { name: /to look at/ })).toBeNull();
    nextWaiting();
    expect(useLayout.getState().desks["/demo"]).toBeUndefined();

    choose("Flow a", "Snooze");
    fireEvent.click(await screen.findByRole("button", { name: /Tomorrow morning/ }));
    await screen.findByText(/is snoozed until tomorrow at/);
    const [, id, { snoozed }] = called("changeChat")[0] as [string, string, { snoozed: number }];
    expect([id, new Date(snoozed * 1000).getHours()]).toEqual(["a", 9]);

    fireEvent.click(screen.getByRole("button", { name: "Snoozed 1" }));
    screen.getByText("Flow b");
    expect(screen.queryByText("Flow a")).toBeNull();
    choose("Flow b", "Bring it back now");
    expect(called("changeChat")[1]).toEqual(["changeChat", "b", { snoozed: 0 }]);
    // The last one is back, so the list is too.
    act(() => useWork.setState({ sessions: [flow("a"), flow("b")] }));
    screen.getByText("Flow a");
  });

  it("starts a flow about an issue, and opens a pull request in its worktree", async () => {
    show([]);
    const pick = async (title: string | RegExp) => {
      choose("demo", "Issues and pull requests");
      fireEvent.click(await screen.findByRole("button", { name: title }));
    };
    await pick(/It rounds up/);
    await waitFor(() => expect(useDrafts.getState().drafts.new?.text).toBe("Work on issue #7: It rounds up"));
    expect(useLayout.getState().desks["/demo"].tabs).toHaveLength(1);
    act(() => useWork.setState({ sessions: [] }));
    await pick(/Round half up/);
    await waitFor(() => expect(useLayout.getState().desks["/trees/pr-9"]?.tabs).toHaveLength(1));
    expect(called("checkOut")).toEqual([["checkOut", "/demo", 9]]);
    await pick("Review");
    await waitFor(() => expect(useDrafts.getState().drafts.new?.text).toMatch(/^Review pull request #9/));
    expect(called("checkOut")).toHaveLength(1);

    calls.runs = [".claude/settings.json"];
    calls.list = [];
    await pick(/Round half up/);
    fireEvent.click(await screen.findByRole("button", { name: ".claude/settings.json" }));
    await waitFor(() => expect(useLayout.getState().space).toBe("/trees/pr-9"));
    expect(called("newChat")).toEqual([]);
    await pick(/Round half up/);
    fireEvent.click(await screen.findByRole("button", { name: "Start a flow anyway" }));
    await waitFor(() => expect(called("newChat")).toHaveLength(1));
  });

  it("changes the settings of the workspace", async () => {
    show([flow("a")]);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const box = await screen.findByRole("combobox", { name: /Move quiet flows/ });
    expect((box as HTMLSelectElement).value).toBe("14");
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect((box as HTMLSelectElement).value).toBe(""));
    fireEvent.click(screen.getByRole("checkbox", { name: /Keep this computer awake/ }));
    await waitFor(() => expect(called("changeSettings")).toEqual([
      ["changeSettings", { archiveAfter: null }], ["changeSettings", { keepAwake: false }],
    ]));
    fireEvent.click(await screen.findByRole("button", { name: "Give docs to every agent" }));
    await screen.findByRole("checkbox", { name: /docs/ });
    fireEvent.change(screen.getByRole("textbox", { name: "Add one" }), { target: { value: "npx one" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    // It is tried at once.
    await screen.findByText(/2 tools: greet, wave/);
    // What many people want is one click away.
    fireEvent.click(screen.getByRole("button", { name: "Add playwright" }));
    await waitFor(() => expect(called("addTools")).toEqual([["addTools", "npx one"], ["addTools", "npx @playwright/mcp@latest --headless --isolated"]]));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  });

  it("says what goes on now, and leads to it", () => {
    show([flow("a", { state: "blocked", line: "May I?" }), flow("b", { state: "working" }), flow("c")]);
    fireEvent.click(screen.getByRole("button", { name: "1 to see · 1 working" }));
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
