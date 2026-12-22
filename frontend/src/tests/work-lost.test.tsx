import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Terminal } from "@xterm/xterm";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@/context/ThemeContext";
import { stash, tellAgent, unstash, setDraft, useDrafts, useStash } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { DiffView } from "@/features/work/DiffView";
import { goTo } from "@/features/work/Find";
import { useLayout } from "@/features/work/layout";
import { Sidebar } from "@/features/work/Sidebar";
import { useWork } from "@/features/work/store";
import { swipe } from "@/features/work/TerminalPane";
import type { ChatDetail, Item, Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], attached: () => {} }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    if (name === "attach") return new Promise((done) => { calls.attached = () => done({ id: "f", name: "report.pdf" }); });
    return Promise.resolve(name === "agents" || name === "workflows" ? [] : name === "files" ? { files: [] } : {});
  } }),
}));

const session = (id: string): Session => ({ id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", createdAt: 1, updatedAt: 1 });
const detail = (id: string): ChatDetail => ({
  ...session(id), level: "ask", options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
} as ChatDetail);
const begin = (text = "Hi") => useWork.setState({
  link: "open", listed: true, gone: [], sessions: [session("a"), session("b")],
  chats: { a: { detail: detail("a"), items: [{ id: "u", kind: "user", at: 1, text, files: [], images: [] } as Item] } },
});
let coarse = false;

beforeEach(() => {
  calls.list = []; coarse = false;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: coarse, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useDrafts.setState({ drafts: {} }); useStash.setState({ stashed: [] });
  useLayout.setState({ space: "/demo", desks: {}, folded: [] });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
  begin();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("a message waits for a file that was dropped on its flow in the list", async () => {
  render(<ThemeProvider><MemoryRouter><Sidebar /><ChatPane id="a" space="/demo" pane="p" focused visible /></MemoryRouter></ThemeProvider>);
  fireEvent.drop(screen.getByTitle("Flow a"), { dataTransfer: { types: ["Files"], files: [new File(["x"], "report.pdf")] } });
  screen.getByText("Attaching…");
  const box = screen.getByRole("textbox", { name: /^Message/ });
  fireEvent.change(box, { target: { value: "Sum up this report" } });
  await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
  expect(calls.list.filter(([name]) => name === "sendMessage")).toEqual([]);
  await act(async () => { calls.attached(); });
  await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
  expect(calls.list.find(([name]) => name === "sendMessage")![2]).toMatchObject({ text: "Sum up this report", attached: [{ id: "f", name: "report.pdf" }] });
});

it("a comment that is being written stays, and goes to the flow it named", async () => {
  coarse = true;
  const sent = vi.fn();
  let front = session("a");
  render(<DiffView patch={"@@ -1,2 +1,2 @@\n one\n-two\n+three\n"} path="a.txt" onComment={sent} to={() => front} />);
  fireEvent.click(screen.getByText("three"));
  const box = () => screen.getByLabelText<HTMLTextAreaElement>("Comment for the agent");
  fireEvent.change(box(), { target: { value: "Say four" } });
  front = session("b");
  fireEvent.click(screen.getByText("one"));  // To put the keyboard away.
  fireEvent.click(screen.getByText("three"));
  expect(box().value).toBe("Say four");
  screen.getByText(/Flow a/);
  fireEvent.click(screen.getByRole("button", { name: "Add to flow" }));
  expect(sent).toHaveBeenCalledWith(2, "three", "Say four", session("a"));
  await tellAgent("/demo", "Say four", session("a"));
  expect(useDrafts.getState().drafts.a.text).toBe("Say four");
});

it("a screen reader hears that the agent works and that it is done, not each second", () => {
  begin();
  const state = (now: Session["state"]) => act(() => useWork.setState((s) => ({ chats: { a: { ...s.chats.a, detail: { ...detail("a"), state: now } } } })));
  state("working");
  render(<MemoryRouter><ChatPane id="a" space="/demo" focused visible pane="p" /></MemoryRouter>);
  const said = screen.getByRole("status");
  expect(said.textContent).toBe("Working");
  state("blocked");
  expect(said.textContent).toBe("Needs you");
  state("idle");
  expect(said.textContent).toBe("Done");
});

it("find opens the long message that has the words", async () => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  Range.prototype.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  begin(`${"line\n".repeat(60)}needle`);
  render(<ChatPane id="a" space="/demo" pane="p" focused visible />);
  screen.getByText("Show all of it");
  await act(async () => goTo("a", "u", "needle"));
  screen.getByText("Show less");
});

it("a message put aside leaves the choice of a worktree with its flow", () => {
  setDraft("new", { text: "first", apart: true });
  stash("new", useDrafts.getState().drafts.new);
  expect(useDrafts.getState().drafts.new).toMatchObject({ text: "", apart: true });
  setDraft("other", { apart: false });
  unstash("other", useStash.getState().stashed[0].at);
  expect(useDrafts.getState().drafts.other).toMatchObject({ text: "first", apart: false });
});

it("another tab of the browser does not take away text that is not saved", async () => {
  const here = await import("@/features/work/unsaved");
  vi.resetModules();
  const there = await import("@/features/work/unsaved");
  const key = here.keyOf("/demo", "a.txt");
  const one = { text: "an hour of work", saved: { text: "one\n", digest: "d", crlf: false } };
  there.setUnsaved(key, one);
  await new Promise((done) => setTimeout(done, 450));
  here.setUnsaved(key, null);  // It read the file again.
  vi.resetModules();
  expect((await import("@/features/work/unsaved")).useUnsaved.getState()[key]).toEqual(one);
  there.setUnsaved(key, null);
});

it("a swipe tells a program where the finger is", async () => {
  const sent: string[] = [];
  const term = new Terminal({ allowProposedApi: true, cols: 80, rows: 24 });
  term.onData((data) => sent.push(data));
  await new Promise<void>((done) => term.write("\x1b[?1000h\x1b[?1006h", done));
  const element = document.createElement("div");
  element.innerHTML = '<div class="xterm-screen"></div>';
  element.firstElementChild!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 480 }) as DOMRect;
  const end = swipe(element, term);
  for (const [type, clientY] of [["touchstart", 310], ["touchmove", 270]] as const) {
    element.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { touches: [{ clientX: 705, clientY }] }));
  }
  end();
  expect(sent.join("")).toBe("\x1b[<65;71;16M".repeat(2));
});
