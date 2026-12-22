import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useDrafts } from "@/features/work/actions";
import { ChangesPanel } from "@/features/work/ChangesPanel";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { panes, useLayout } from "@/features/work/layout";
import { RunPane } from "@/features/work/RunPane";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";
import { WorkflowPane } from "@/features/work/WorkflowPane";
import type { RunFeedHandlers } from "@/services/api/runs";
import type { RunView } from "@/types/run";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
let feed: RunFeedHandlers;

vi.mock("@/features/work/api", () => {
  const answers: Record<string, unknown> = {
    files: { files: ["src/app.py", "README.md"], truncated: false },
    agents: [{ id: "codex", available: true, favourite: true }],
    unqueue: { id: "q1", text: "Earlier words", images: [] },
    newChat: { id: "n", kind: "agent", space: "/demo", state: "idle", title: "New chat" },
    changes: {
      repos: ["."], repo: ".", base: "main", branch: { name: "main", upstream: null, ahead: 0, behind: 0 },
      files: [{ path: "new.py", oldPath: "old.py", status: "R", added: 0, removed: 0 }],
    },
    commit: { commit: "abcdef123", pushed: null, pushError: null },
    discard: { snapshot: "s", paths: ["old.py", "new.py"] },
    runInputs: [],
    launchedWith: { inputs: { to_whom: "Ann" } },
    workflows: [{ name: "note", description: "", inputs: { to_whom: "Who gets it" }, tasks: [] }],
  };
  return {
    reason: (error: unknown) => String(error),
    api: new Proxy({}, {
      get: (_, name: string) => (...args: unknown[]) => {
        calls.list.push([name, ...args]);
        return Promise.resolve(answers[name] ?? {});
      },
    }),
  };
});
vi.mock("@/services/api/flows", () => ({ getFlows: () => Promise.resolve([]) }));
vi.mock("@/features/dashboard/components/launch-preview", () => ({
  useLaunchPreview: () => ({ ready: true, panel: null, data: undefined }),
}));
vi.mock("@/services/api/runs", () => ({
  fetchRunSummary: (flowId: string) => Promise.resolve({
    flowId, status: "failed", failures: [{ task: "check", excerpt: "it broke" }], results: [], unavailable: [],
    nextSteps: [{ acts: true, copyText: `atelier run --resume ${flowId}` }],
  }),
  openRunFeed: (_: string, handlers: RunFeedHandlers) => {
    feed = handlers;
    return { watch: () => {}, close: () => {} };
  },
}));

const called = (name: string) => calls.list.filter((c) => c[0] === name);

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useWork.setState({ link: "open", sessions: [], chats: {} });
  useDrafts.setState({ drafts: {} });
  useLayout.setState({ space: "/demo", desks: {} });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a chat", () => {
  const detail: ChatDetail = {
    id: "c", kind: "agent", space: "/demo", state: "idle", title: "New chat", harness: "codex", level: "ask",
    options: [], commands: [{ name: "review", description: "Look at the changes" }], images: false, usage: null,
    queue: [], paused: false, connecting: false, note: null,
  };
  const open = (items: Item[], over: Partial<ChatDetail> = {}) => {
    const chat = { ...detail, ...over };
    useWork.setState({ sessions: [chat], chats: { c: { items, detail: chat } } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    return screen.getByLabelText<HTMLTextAreaElement>("Message to the agent");
  };
  const type = (box: HTMLTextAreaElement, text: string) =>
    fireEvent.change(box, { target: { value: text, selectionStart: text.length } });

  it("puts a chosen file in the message and sends it with Enter", async () => {
    const box = open([]);
    await waitFor(() => expect(useData.getState().files["/demo"]).toBeDefined());
    type(box, "Fix @app");
    screen.getByRole("option", { name: /app\.py/ });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("Fix @src/app.py ");
    expect(called("sendMessage")).toEqual([]);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(box.value).toBe(""));
    expect(called("sendMessage")).toEqual([
      ["sendMessage", "c", { text: "Fix @src/app.py", images: [], files: ["src/app.py"] }, false],
    ]);
  });

  it("answers a permission question with a number key, once", async () => {
    open([
      { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] },
      { id: "q", at: 1, kind: "ask", call: "x", title: "rm -r build", toolKind: "execute", answer: null, options: [
        { id: "no", name: "No", kind: "reject_once" }, { id: "yes", name: "Yes", kind: "allow_once" },
      ] },
    ], { state: "blocked" });
    const card = screen.getByRole("group", { name: "The agent asks: rm -r build" });
    expect(card.textContent).toContain("Run this command?");
    expect(card.textContent).toContain("$ rm -r build");
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "1" });
    fireEvent.keyDown(card, { key: "2" });
    await waitFor(() => expect(called("answer")).toEqual([["answer", "c", "q", "yes"]]));
  });

  it("keeps what is being written when a waiting message comes back for editing", async () => {
    const box = open([{ id: "u", at: 0, kind: "user", text: "go", files: [], images: [] }],
      { state: "working", queue: [{ id: "q1", text: "Earlier words" }] });
    type(box, "New words");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(box.value).toBe("Earlier words\n\nNew words"));
  });

  it("keeps what is written while a message is on its way", async () => {
    const box = open([]);
    type(box, "First");
    fireEvent.keyDown(box, { key: "Enter" });
    type(box, "First and more");
    await waitFor(() => expect(box.value).toBe("and more"));
  });

  it("gives back the unsent message of a chat that is gone", async () => {
    useWork.setState({ sessions: [], chats: {} });
    useDrafts.setState({ drafts: { c: { text: "Half a thought", images: [] } } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    fireEvent.click(screen.getByRole("button", { name: "Put it in a new chat" }));
    await waitFor(() => expect(useDrafts.getState().drafts).toEqual({ n: { text: "Half a thought", images: [] } }));
  });

  it("shows an answer with a link that is not a valid address", () => {
    open([
      { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] },
      { id: "a", at: 1, kind: "assistant", text: "See [the report](docs/100%.md) first" },
    ]);
    screen.getByRole("button", { name: "the report" });
  });

  it("offers to undo a restore only while nothing came after it", async () => {
    const notice: Item = { id: "n", at: 1, kind: "notice", text: "Restored 1 file.", tone: "info", snapshot: "abc" };
    const user: Item = { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] };
    open([user, notice]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(called("rewind")).toEqual([["rewind", "c", "n"]]));
    cleanup();
    open([user, notice, { ...user, id: "u2" }]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("the changes", () => {
  it("commits and discards both names of a renamed file", async () => {
    render(<ChangesPanel space="/demo" />);
    const box = await screen.findByLabelText<HTMLTextAreaElement>("Commit message");
    fireEvent.change(box, { target: { value: "Rename it" } });
    // The message outlives the panel, as other unsent text does.
    cleanup();
    render(<ChangesPanel space="/demo" />);
    expect((await screen.findByLabelText<HTMLTextAreaElement>("Commit message")).value).toBe("Rename it");
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    await waitFor(() => expect(called("commit")).toEqual([["commit", "/demo", ".", "Rename it", ["old.py", "new.py"], false]]));
    await waitFor(() => expect(useDrafts.getState().drafts).toEqual({}));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes in new.py" }));
    await waitFor(() => expect(called("discard")).toEqual([["discard", "/demo", ".", ["old.py", "new.py"]]]));
  });
});

describe("a workflow run", () => {
  const view = (over: Partial<RunView>): RunView => ({
    flowId: "20261221_ab12cd34_note", conduitName: "note", status: "running", startedAt: "2026-12-21T10:00:00Z",
    currentTasks: [], tasks: [], ...over,
  } as RunView);
  const show = async (over: Partial<RunView>) => {
    render(<MemoryRouter><RunPane flowId="20261221_ab12cd34_note" space="/demo" visible /></MemoryRouter>);
    await act(async () => feed.onFlow(view(over)));
  };
  const buttons = () => screen.getAllByRole("button").map((b) => b.textContent?.trim()).filter((n) => /Stop|Fix|Continue|Run again/.test(n!));

  it("can be stopped while it runs", async () => {
    await show({ currentTasks: ["check"] });
    expect(buttons()).toEqual(["Stop"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(called("stopRun")).toHaveLength(1));
  });

  it("is not a failure to fix when a person stopped it", async () => {
    await show({ status: "stopped", finishedAt: "2026-12-21T10:01:00Z" });
    expect(buttons()).toEqual(["Run again"]);
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    const [tab] = useLayout.getState().desks["/demo"].tabs;
    expect(panes(tab.root)[0].view).toEqual({ kind: "workflow", ref: "note", again: "20261221_ab12cd34_note" });
  });

  it("goes on after a failure without leaving the page", async () => {
    await show({ status: "failed", finishedAt: "2026-12-21T10:01:00Z" });
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() => expect(called("resumeRun")).toEqual([["resumeRun", "20261221_ab12cd34_note"]]));
    expect(buttons()).toEqual(["Fix with an agent", "Continue", "Run again"]);
  });

  it("starts again from the same inputs", async () => {
    render(<MemoryRouter><WorkflowPane space="/demo" pane="p" name="note" again="20261221_ab12cd34_note" /></MemoryRouter>);
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: /to_whom/ })).value).toBe("Ann");
  });
});
