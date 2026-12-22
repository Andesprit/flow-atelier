import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useDrafts, usePrefs, useStash } from "@/features/work/actions";
import { ChangesPanel } from "@/features/work/ChangesPanel";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { DiffView } from "@/features/work/DiffView";
import { useLayout } from "@/features/work/layout";
import { connect, more, useWork, watch } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], fail: new Set<string>(), hold: {} as Record<string, Promise<unknown>> }));
vi.mock("@/features/work/api", () => {
  const answers: Record<string, unknown> = {
    files: { files: [], truncated: false }, agents: [{ id: "codex", available: true, installed: true }], workflows: [],
    unqueue: { id: "q1", text: "Earlier words", images: [] },
    changes: {
      repos: ["."], repo: ".", base: "main", branch: { name: "work", upstream: "origin/work", ahead: 0, behind: 0 },
      files: [{ path: "a.py", oldPath: null, status: "M", added: 1, removed: 0 }],
    },
    pullRequest: { pullRequest: null }, attach: { id: "p", name: "picture-1.png" },
  };
  return {
    reason: (error: unknown) => String(error),
    api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
      calls.list.push([name, ...args]);
      if (calls.fail.has(name)) return Promise.reject(new Error("Can't reach the flow-atelier API"));
      return calls.hold[name] ?? Promise.resolve(answers[name] ?? {});
    } }),
  };
});
const called = (name: string) => calls.list.filter((c) => c[0] === name);
let coarse = false;
beforeEach(() => {
  calls.list = []; calls.fail.clear(); calls.hold = {}; coarse = false;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: coarse, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useWork.setState({ link: "open", listed: true, sessions: [], chats: {}, gone: [] });
  useDrafts.setState({ drafts: {} }); useStash.setState({ stashed: [] }); usePrefs.setState({ picked: {} });
  useLayout.setState({ space: "/demo", desks: {} });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const detail: ChatDetail = {
  id: "c", kind: "agent", space: "/demo", state: "idle", title: "x", harness: "codex", level: "ask",
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const user = (id: string, text: string): Item => ({ id, at: 0, kind: "user", text, files: [], images: [] });
const open = (items: Item[], over: Partial<ChatDetail> = {}) => {
  const chat = { ...detail, ...over };
  useWork.setState({ sessions: [chat], chats: { c: { items, detail: chat } } });
  render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
  return screen.getByLabelText<HTMLTextAreaElement>(/^Message to/);
};
const type = (box: HTMLTextAreaElement, text: string) => fireEvent.change(box, { target: { value: text, selectionStart: text.length } });
const push = (item: Item, over: Partial<ChatDetail>) => act(() => useWork.setState((s) => ({
  chats: { c: { items: [...s.chats.c.items, item], detail: { ...s.chats.c.detail, ...over } as ChatDetail } },
})));

describe("a question that comes while someone writes", () => {
  it("leaves the keys to the message, so that no digit of it allows a command", async () => {
    const box = open([user("u", "go")], { state: "working" });
    act(() => box.focus());
    type(box, "Please use ");
    expect(document.activeElement).toBe(box);
    push({ id: "q", at: 1, kind: "ask", call: "x", title: "rm -rf build", toolKind: "execute", answer: null, options: [
      { id: "once", name: "Allow", kind: "allow_once" }, { id: "always", name: "Always allow", kind: "allow_always" }, { id: "no", name: "No", kind: "reject_once" },
    ] }, { state: "blocked" });
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(document.activeElement!, { key: "2" });
    expect(called("answer")).toEqual([]);
  });
  it("takes them when the box is empty", () => {
    const box = open([user("u", "go"), { id: "r", at: 0, kind: "run", flow: "f", name: "note", status: "running", text: "" }], { state: "working" });
    act(() => box.focus());
    act(() => useWork.setState((s) => ({ chats: { ...s.chats, "run:f": { items: [{ id: "q", at: 0, kind: "request", step: "s", request: {
      requestId: "q", flowId: "f", task: "ask", kind: "question", prompt: "Which name?", fields: [], askedAt: "", approval: false,
    } } as unknown as Item], detail: {} as never } } })));
    expect((document.activeElement as HTMLTextAreaElement).name).toBe("answer");
  });
});

describe("what is being written stays when an old message comes back", () => {
  it("to write it again here", async () => {
    const box = open([user("u", "Old message"), { id: "a", at: 1, kind: "assistant", text: "ok" }]);
    type(box, "A long half-written message");
    fireEvent.click(screen.getByRole("button", { name: "Write this message again" }));
    fireEvent.click(screen.getByRole("button", { name: "Write here" }));
    await waitFor(() => expect(called("cutChat")).toHaveLength(1));
    await waitFor(() => expect(useDrafts.getState().drafts.c.text).toBe("Old message\n\nA long half-written message"));
  });
  it("to fix a run", async () => {
    const box = open([user("u", "go"), { id: "r", at: 0, kind: "run", flow: "f", name: "note", status: "failed", text: "" }]);
    type(box, "A long half-written message");
    fireEvent.click(screen.getByRole("button", { name: "Fix with an agent" }));
    await waitFor(() => expect(useDrafts.getState().drafts.c.text).toBe("This run failed. Find the cause and fix it.\n\nA long half-written message"));
  });
  it("also what was typed in the meantime", async () => {
    let give = (_: unknown) => {};
    calls.hold.unqueue = new Promise((resolve) => { give = resolve; });
    const box = open([user("u", "go")], { state: "working", queue: [{ id: "q1", text: "Earlier words" }] });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    type(box, "typed meanwhile");
    await act(async () => give({ id: "q1", text: "Earlier words", images: [] }));
    expect(useDrafts.getState().drafts.c.text).toBe("Earlier words\n\ntyped meanwhile");
  });
});

it("asks for earlier messages again after a flow was closed and opened", () => {
  class Socket {
    static OPEN = 1; static CONNECTING = 0; static last: Socket;
    readyState = 1; sent: { type: string }[] = [];
    onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void;
    constructor() { Socket.last = this; }
    send(text: string) { this.sent.push(JSON.parse(text) as { type: string }); }
    close() { this.readyState = 3; }
  }
  vi.stubGlobal("WebSocket", Socket);
  const leave = connect();
  Socket.last.onopen!();
  const say = (message: unknown) => act(() => Socket.last.onmessage!({ data: JSON.stringify(message) }));
  const part = { type: "items", session: "c", items: [user("m150", "x")], detail, earlier: 150, before: "m149" };
  let stop = watch("c");
  say(part);
  more("c");
  say({ type: "earlier", session: "c", to: "m150", items: [user("m100", "y")], earlier: 100, before: "m99" });
  stop();
  stop = watch("c");
  say(part);
  Socket.last.sent = [];
  more("c");
  expect(Socket.last.sent.map(({ type }) => type)).toEqual(["more"]);
  stop(); leave();
});

it("keeps a comment on a line while the file changes", async () => {
  const patch = (extra: string) => `diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1,2 +1,3 @@\n one\n+two\n${extra} three\n`;
  const { rerender } = render(<DiffView patch={patch("")} path="a.py" onComment={() => {}} />);
  fireEvent.click(screen.getAllByRole("button", { name: "Comment on line 2" })[0]);
  fireEvent.change(screen.getByLabelText("Comment for the agent"), { target: { value: "This should be a constant, because" } });
  rerender(<DiffView patch={patch("+four\n")} path="a.py" onComment={() => {}} />);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Comment for the agent").value).toBe("This should be a constant, because");
});

it("keeps the description of a pull request when the changes cannot be read for a moment", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(<ChangesPanel space="/demo" />);
  fireEvent.click(await screen.findByRole("button", { name: "Open a pull request" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "A long description" } });
  calls.fail.add("changes");
  await act(() => vi.advanceTimersByTimeAsync(4100));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Description").value).toBe("A long description");
});

it("keeps half an answer when its pane is closed", () => {
  const form: Item = { id: "f", at: 1, kind: "form", text: "", answer: null, fields: [
    { id: "a", text: "Why?", label: null, type: "string", default: null, of: null, secret: false, required: false, options: [] },
    { id: "b", text: "How?", label: null, type: "string", default: null, of: null, secret: false, required: false, options: [] },
  ] };
  open([user("u", "go"), form], { state: "blocked" });
  fireEvent.change(screen.getByLabelText("Why?"), { target: { value: "A long answer" } });
  cleanup();
  open([user("u", "go"), form], { state: "blocked" });
  expect(screen.getByLabelText<HTMLInputElement>("Why?").value).toBe("A long answer");
});

it("begins a new line with Return on a phone, and keeps that answer too", () => {
  coarse = true;
  open([user("u", "go"), { id: "r", at: 0, kind: "run", flow: "f", name: "note", status: "running", text: "" }], { state: "working" });
  act(() => useWork.setState((s) => ({ chats: { ...s.chats, "run:f": { items: [{ id: "q", at: 0, kind: "request", step: "s", request: {
    requestId: "q", flowId: "f", task: "ask", kind: "question", prompt: "Which name?", fields: [], askedAt: "", approval: false,
  } } as unknown as Item], detail: {} as never } } })));
  const box = screen.getByLabelText<HTMLTextAreaElement>("Answer");
  fireEvent.change(box, { target: { value: "First line" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(called("answerRun")).toEqual([]);
});

it("leaves the caret alone after the same message was recalled twice", () => {
  const box = open([user("u1", "yes"), user("u2", "yes")]);
  act(() => box.focus());
  fireEvent.keyDown(box, { key: "ArrowUp" });
  expect(box.value).toBe("yes");
  fireEvent.keyDown(box, { key: "ArrowUp" });
  box.value = "yes!";
  box.setSelectionRange(4, 4);
  fireEvent.input(box);
  type(box, "yes, do it");
  expect(box.selectionStart).toBe(10);
});

it("keeps a picture that was put aside as a file", async () => {
  useDrafts.setState({ drafts: { c: { text: "", images: [{ mime: "image/png", data: "AAAA" }] } } });
  const box = open([user("u", "go")]);
  fireEvent.keyDown(box, { key: "s", ctrlKey: true });
  expect(useStash.getState().stashed[0].draft.images).toHaveLength(1);
  await waitFor(() => expect(useStash.getState().stashed[0].files).toEqual([{ id: "p", name: "picture-1.png" }]));
  const kept = useStash.persist.getOptions().storage!.getItem("atelier.work.stash") as { state: { stashed: { draft: { attached: unknown[] } }[] } };
  expect(kept.state.stashed[0].draft.attached).toEqual([{ id: "p", name: "picture-1.png" }]);
  fireEvent.click(screen.getByRole("button", { name: "1 put aside" }));
  fireEvent.click(screen.getByRole("button", { name: /^Picture/ }));
  expect(useStash.getState().stashed).toEqual([]);
  expect(useDrafts.getState().drafts.c.images).toHaveLength(1);
});

it("keeps the place when the last of the earlier messages come", () => {
  open(Array.from({ length: 80 }, (_, n) => user(`u${n}`, `message ${n}`)));
  const root = document.documentElement;
  let top = 100; const set: number[] = [];
  Object.defineProperty(root, "scrollHeight", { configurable: true, get: () => document.querySelectorAll("[data-mine]").length * 100 });
  Object.defineProperty(root, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = v; set.push(v); } });
  fireEvent.click(screen.getByText("Show earlier messages"));
  expect(set).toEqual([3100]);
  fireEvent.click(screen.getByText("Show earlier messages"));
  expect(set).toHaveLength(2);
  delete (root as unknown as Record<string, unknown>).scrollHeight; delete (root as unknown as Record<string, unknown>).scrollTop;
});

it("sends once for two taps", async () => {
  let give = (_: unknown) => {};
  calls.hold.sendMessage = new Promise((resolve) => { give = resolve; });
  open([user("u", "go"), { id: "n", at: 1, kind: "notice", tone: "error", text: "It broke" }, { id: "t", at: 1, kind: "assistant", text: "half" },
    { id: "n2", at: 1, kind: "notice", tone: "error", text: "The agent stopped" }]);
  const button = screen.getByRole("button", { name: "Continue" });
  fireEvent.click(button); fireEvent.click(button);
  await act(async () => give(undefined));
  expect(called("sendMessage")).toHaveLength(1);
});
