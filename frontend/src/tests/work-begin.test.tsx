import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useDrafts, usePrefs } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { focusedPane, useLayout } from "@/features/work/layout";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Space, WorkflowInfo } from "@/features/work/types";
import { WorkflowPane } from "@/features/work/WorkflowPane";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], workflows: {} as Record<string, unknown[]>, effects: {} as Record<string, string[]> }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    const [first] = args as [{ space: string; harness: string } & string];
    const answers: Record<string, () => unknown> = {
      newChat: () => ({ id: `new-${calls.list.length}`, kind: "agent", space: first.space, state: "idle", title: "New flow", harness: first.harness, level: "edits" }),
      newWorktree: () => ({ path: "/trees/film", branch: "atelier/film" }),
      reviewWorkflow: () => ({ effects: calls.effects[first] ?? ["film.write · Shell"], digest: `read in ${first}`, file: "/films/.atelier/conduits/film/conduit.yaml" }),
      workflows: () => calls.workflows[first] ?? [], files: () => ({ files: [] }), agents: () => [{ id: "codex", available: true, installed: true }],
      spaces: () => ({ spaces }),
    };
    return Promise.resolve(answers[name]?.() ?? {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name).map((c) => c.slice(1));

const space = (path: string, name: string): Space => ({ path, name, branch: "main", git: true, home: false, worktrees: [] });
const spaces = [space("/shop", "shop"), space("/films", "films")];
const workflow = (name: string, over: Partial<WorkflowInfo> = {}): WorkflowInfo => ({
  name, source: "project", description: `About ${name}`, main: null, error: null, inputs: [], steps: [{ name: "write", about: "Write it", tool: "tool:bash" }], ...over,
} as WorkflowInfo);
const film = workflow("film", { main: "topic", inputs: [{ name: "topic", about: "What it is about", default: "rivers" }, { name: "length", about: "In seconds", default: "60" }] });
const chat = (over: Partial<ChatDetail> = {}): ChatDetail => ({
  id: "a", kind: "agent", space: "/shop", state: "idle", title: "New flow", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null, ...over,
});

beforeEach(() => {
  calls.list = []; calls.effects = {};
  calls.workflows = { "/shop": [workflow("ship"), workflow("note", { source: "global" })], "/films": [film, workflow("note", { source: "global" })], "/trees/film": [] };
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useDrafts.setState({ drafts: {} });
  usePrefs.setState({ apart: false, harness: "codex" });
  useData.setState({ spaces, workflows: {}, files: {} });
  useLayout.setState({ space: "/shop", desks: {} });
  useWork.setState({ link: "open", listed: true, sessions: [], gone: [], plans: [], chats: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (over: Partial<ChatDetail> = {}) => {
  const one = chat(over);
  useWork.setState({ sessions: [one], chats: { a: { items: [], detail: one } } });
  render(<MemoryRouter><ChatPane id="a" space={one.space} pane="x" focused visible /></MemoryRouter>);
};
const choose = () => render(<MemoryRouter><WorkflowPane space="/shop" pane="x" focused /></MemoryRouter>);
const pick = async (title: string, name: string) => {
  fireEvent.click(screen.getByTitle(title));
  fireEvent.click(await screen.findByRole("button", { name }));
};
/** The flow or the choice of a workflow that the person looks at now. */
const seen = (at: string) => focusedPane(at)?.view as { kind: string; ref: string } | undefined;

it("begins with a chat or with a workflow", async () => {
  open();
  const ways = screen.getByRole("group", { name: "How to begin" });
  expect(within(ways).getByRole("button", { name: "Chat" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(ways).getByRole("button", { name: "Run a workflow" }));
  await waitFor(() => expect(seen("/shop")).toMatchObject({ kind: "workflow" }));
  // An agent that is ready stays for the next message.
  expect(called("closeSession")).toEqual([]);
});

it("offers the workflows of this folder, of every folder and of the other projects", async () => {
  choose();
  within(await screen.findByRole("region", { name: "In shop" })).getByRole("button", { name: /^ship/ });
  within(screen.getByRole("region", { name: "For every folder" })).getByRole("button", { name: /^note/ });
  const films = within(await screen.findByRole("region", { name: "From films" }));
  expect(films.queryByRole("button", { name: /^note/ })).toBeNull();
  fireEvent.click(films.getByRole("button", { name: /^film/ }));
  await waitFor(() => expect(called("newChat")[0]).toMatchObject([{ space: "/shop", harness: "workflow:film@/films" }]));
});

it("finds one among many", async () => {
  calls.workflows["/shop"] = Array.from({ length: 9 }, (_, i) => workflow(`step-${i}`));
  choose();
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "about step-4" } });
  expect(screen.getAllByRole("button", { name: /^step-/ }).length).toBe(1);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
  screen.getByText("No workflow fits “nothing”.");
});

it("runs with the defaults when nothing is filled in", async () => {
  open({ harness: "workflow:film@/films" });
  await waitFor(() => expect(useData.getState().workflows["/films"]).toBeDefined());
  screen.getByText("The workflow is from films");
  expect((await screen.findByLabelText<HTMLTextAreaElement>("length")).placeholder).toBe("60");
  await screen.findByText("film.write · Shell");
  const run = screen.getByRole<HTMLButtonElement>("button", { name: "Run film" });
  expect(run.textContent).toContain("Run with the defaults");
  fireEvent.click(run);
  await waitFor(() => expect(called("sendMessage")[0]?.slice(0, 2)).toMatchObject(["a", { text: "", inputs: {}, digest: "read in /shop" }]));
});

it("takes the workflow and what is filled in to another folder", async () => {
  calls.workflows["/shop"] = [film];
  open({ harness: "workflow:film" });
  fireEvent.change(await screen.findByLabelText("length"), { target: { value: "90" } });
  await pick("Choose another folder", "films");
  await waitFor(() => expect(called("newChat")[0]).toMatchObject([{ space: "/films", harness: "workflow:film@/shop" }]));
  await waitFor(() => expect(seen("/films")).toMatchObject({ kind: "chat" }));
  expect(useDrafts.getState().drafts[seen("/films")!.ref]).toMatchObject({ inputs: { length: "90" } });
});

it("runs in a new worktree what the person read, with the steps of the project", async () => {
  calls.workflows["/shop"] = [film];
  open({ harness: "workflow:film" });
  await screen.findByText("film.write · Shell");
  fireEvent.click(screen.getByRole("button", { name: "This folder" }));
  fireEvent.click(await screen.findByRole("button", { name: /^A new worktree/ }));
  fireEvent.click(screen.getByRole("button", { name: "Run film" }));
  await waitFor(() => expect(called("newWorktree")[0]).toEqual(["/shop", { task: "film" }]));
  await waitFor(() => expect(called("newChat")[0]).toMatchObject([{ space: "/trees/film", harness: "workflow:film@/shop", message: { digest: "read in /trees/film" } }]));
});

it("does not approve other steps than the person read", async () => {
  calls.workflows["/shop"] = [film];
  calls.effects["/trees/film"] = ["film.write · Shell", "film.send · Shell"];
  open({ harness: "workflow:film" });
  await screen.findByText("film.write · Shell");
  fireEvent.click(screen.getByRole("button", { name: "This folder" }));
  fireEvent.click(await screen.findByRole("button", { name: /^A new worktree/ }));
  fireEvent.click(screen.getByRole("button", { name: "Run film" }));
  await waitFor(() => expect(called("newChat")[0]).toMatchObject([{ message: { digest: "read in /shop" } }]));
});
