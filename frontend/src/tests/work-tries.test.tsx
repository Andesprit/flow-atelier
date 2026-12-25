import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { DeleteDialog, useSessionItems } from "@/features/work/SessionMenu";
import { useWork } from "@/features/work/store";
import { ApiError } from "@/services/client";
import type { ChatDetail, Item, Level, Session, SessionState, Space } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], clash: false }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    if (name === "bring" && calls.clash) return Promise.reject(new ApiError(409, "Both sides changed the same lines in a.py."));
    if (name === "newChat") return Promise.resolve({ id: "new", kind: "agent", state: "idle", title: "New flow", ...args[0] as object });
    const answers: Record<string, unknown> = {
      files: { files: [] }, workflows: [], spaces: { spaces: useData.getState().spaces }, bring: { snapshot: "abc", paths: ["a.py"] },
      agents: [{ id: "codex", available: true, installed: true }, { id: "claude-code", available: true, installed: true }, { id: "gemini", available: false, installed: true }],
    };
    return Promise.resolve(answers[name] ?? {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name).map(([, ...args]) => args);

const detail = (id: string, over: Partial<ChatDetail> = {}): ChatDetail => ({
  id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [{ id: "model", name: "Model", category: "model", current: "big", choices: [{ value: "big", name: "Big", description: null }, { value: "small", name: "Small", description: null }] },
    { id: "effort", name: "Effort", category: null, current: "high", choices: [] }],
  commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null, ...over,
});
const space = (git = true): Space => ({ path: "/demo", name: "demo", branch: "main", git, home: false, worktrees: [
  { path: "/trees/one", branch: "atelier/one", name: "one", managed: true }, { path: "/trees/two", branch: "atelier/two", name: "two", managed: true }] });
const show = (sessions: ChatDetail[], items: Record<string, Item[]> = {}) => {
  useWork.setState({ link: "open", listed: true, sessions, gone: [], plans: [],
    chats: Object.fromEntries(sessions.map((s) => [s.id, { items: items[s.id] ?? [], detail: s }])) });
  return render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /><DeleteDialog /><Toaster /></MemoryRouter>);
};

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("confirm", () => true);
  Element.prototype.scrollIntoView = () => {};
  useDrafts.setState({ drafts: { a: { text: "Fix the login", images: [] } } });
  useData.setState({ spaces: [space()], files: {}, workflows: {} });
  useLayout.setState({ space: "/demo", desks: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("one message for several agents", () => {
  it("goes to this agent, another model of it and another agent", async () => {
    show([detail("a")]);
    fireEvent.click(await screen.findByRole("button", { name: "Agent" }));
    const list = screen.getByRole("dialog", { name: "Ask another agent too" });
    expect(within(list).queryByRole("button", { name: /gemini/ })).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: /Small/ }));
    fireEvent.click(within(list).getByRole("button", { name: /claude-code/ }));  // It is still open.
    expect(screen.queryByRole("button", { name: "Send later" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(useDrafts.getState().drafts.a).toBeUndefined());
    expect(called("askSeveral")).toEqual([["a", expect.objectContaining({ text: "Fix the login" }), [
      { harness: "codex", picked: [["model", "big"], ["effort", "high"]] },
      { harness: "codex", picked: [["effort", "high"], ["model", "small"]] },
      { harness: "claude-code", picked: [] },
    ]]]);
    expect(called("sendMessage")).toEqual([]);
  });

  it.each([["edits", 0], ["plan", 1]] as [Level, number][])("without git and with %s, offers it %d times", async (level, times) => {
    useData.setState({ spaces: [space(false)] });
    show([detail("a", { level })]);
    await waitFor(() => expect(called("agents").length + 1).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Agent" })).toHaveLength(times));
  });
});

const card = (id: string, title: string): Item => ({ id: `f${id}`, kind: "flow", at: 1, flow: id, title, harness: "codex", group: "u" });
const parent: Item[] = [{ id: "u", kind: "user", at: 1, text: "Fix the login", files: [], images: [] }, card("one", "codex"), card("two", "claude-code")];
const answered: Item[] = [
  { id: "x", kind: "user", at: 1, text: "Fix the login", files: [], images: [] },
  { id: "y", kind: "assistant", at: 2, text: "It works **now**" },
  { id: "z", kind: "turn_end", at: 3, reason: "end_turn", seconds: 65, before: "b1", after: "a1", files: [{ path: "a.py", oldPath: null, status: "M", added: 3, removed: 1 }] },
];
const child = (id: string, state: SessionState) => detail(id, { state, title: id === "one" ? "codex" : "claude-code", parent: "a", space: `/trees/${id}`, line: "Reads a.py" });

describe("what several agents did", () => {
  it("shows each answer with its changes, and brings one home", async () => {
    show([detail("a"), child("one", "idle"), child("two", "working")], { a: parent, one: answered, two: answered.slice(0, 1) });
    const [one, two] = screen.getAllByRole("article");
    expect(one.textContent).toContain("It works now");
    expect(one.textContent).toContain("1m 5s");
    within(one).getByRole("button", { name: /1 file \+3 −1/ });
    expect(two.textContent).toContain("Reads a.py");
    expect(screen.queryByRole("button", { name: /compare/ })).toBeNull();
    expect(screen.queryByText("claude-code at work")).toBeNull();  // The card says so already.
    fireEvent.click(within(one).getByRole("button", { name: /Bring its changes here/ }));
    await waitFor(() => expect(called("bring")).toEqual([["/demo", "/trees/one"]]));
    await within(one).findByRole("button", { name: "Brought here" });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(called("restore")).toEqual([["/demo", "", "abc", ["a.py"]]]);
    await within(one).findByRole("button", { name: /Bring its changes here/ });
  });

  it("lets an agent bring what git cannot", async () => {
    calls.clash = true;
    show([detail("a"), child("one", "idle")], { a: parent.slice(0, 2), one: answered });
    fireEvent.click(screen.getByRole("button", { name: /Bring its changes here/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Let an agent do it" }));
    await waitFor(() => expect(Object.values(useDrafts.getState().drafts).map((draft) => draft.text).join()).toMatch(/\/trees\/one[^]*same lines in a\.py/));
    calls.clash = false;
  });

  it("lets the agent compare them, or deletes them with their worktrees", async () => {
    show([detail("a"), child("one", "idle"), child("two", "failed")], { a: parent, one: answered, two: answered });
    fireEvent.click(screen.getByRole("button", { name: /compare them/ }));
    expect(called("sendMessage")[0]).toEqual(["a", { text: expect.stringContaining("Compare what these agents did") }]);
    fireEvent.click(screen.getByRole("button", { name: /Delete them/ }));
    await waitFor(() => expect(called("deleteChat")).toEqual([["one", true], ["two", true]]));
  });
});

function Row({ session, item }: { session: Session; item?: string }) {
  const { items } = useSessionItems(session);
  return <button type="button" onClick={() => (item ? items.find((one) => one?.label === item) : items.at(-1))!.onSelect()}>row</button>;
}

it("brings the work of a subflow home from its own menu", async () => {
  show([detail("a"), child("one", "idle")]);
  render(<Row session={child("one", "idle")} item="Bring its work to demo" />);
  fireEvent.click(screen.getByRole("button", { name: "row" }));
  await waitFor(() => expect(called("bring")).toEqual([["/demo", "/trees/one"]]));
});

it("offers to delete the worktree of a flow with it, unless another flow works there", async () => {
  show([detail("a"), child("one", "idle")]);
  render(<Row session={child("one", "idle")} />);
  fireEvent.click(screen.getByRole("button", { name: "row" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /Delete its worktree too/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(called("deleteChat")).toEqual([["one", true]]));

  calls.list = [];
  useWork.setState({ sessions: [child("one", "idle"), detail("guest", { space: "/trees/one" })] });
  fireEvent.click(screen.getByRole("button", { name: "row", hidden: true }));
  await waitFor(() => expect(called("deleteChat")).toEqual([["one", false]]));
});
