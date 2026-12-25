import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { mainFlow, RUN, useWork } from "@/features/work/store";
import type { ChatDetail, Item, Session } from "@/features/work/types";
import { StateIcon } from "@/features/work/ui";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : name === "pullRequest" ? { pullRequest: null } : {});
  } }),
}));

const parent: ChatDetail = {
  id: "a", kind: "agent", space: "/demo", state: "idle", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const sub: ChatDetail = { ...parent, id: "b", parent: "a", title: "Release", harness: "workflow:release", state: "blocked" };
const said = { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] } as Item;
const run = { id: "r", kind: "run", at: 2, flow: "f1", name: "release", status: "running", text: "" } as Item;
const request = { id: "q", kind: "request", at: 3, request: {
  requestId: "q1", flowId: "f1", task: "sign-off", kind: "form", prompt: "Publish version 2?", approval: true, askedAt: "",
  fields: [{ name: "approved", description: "" }],
} } as unknown as Item;

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the subflows of a flow", () => {
  it("lets the person answer a workflow's question where they are", async () => {
    useWork.setState({
      link: "open", listed: true, sessions: [parent, sub] as Session[], gone: [], plans: [],
      chats: { a: { items: [said], detail: parent }, b: { items: [said, run], detail: sub }, [RUN + "f1"]: { items: [request], detail: { status: "running" } } } as never,
    });
    render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /></MemoryRouter>);
    screen.getByText("Release: sign-off needs you");
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    await waitFor(() => expect(calls.list).toContainEqual(["answerRun", "f1", "q1", { answers: { approved: "yes" } }]));
  });

  it("shows what an agent asks in a subflow that ran a workflow before", () => {
    const ask = { id: "q", kind: "ask", at: 4, title: "Run rm -rf build", answer: null, options: [{ id: "y", name: "Allow", kind: "allow_once" }, { id: "n", name: "Reject", kind: "reject_once" }] };
    const over = { ...run, status: "completed", results: [] };
    useWork.setState({
      link: "open", listed: true, sessions: [parent, { ...sub, harness: "codex" }] as Session[], gone: [], plans: [],
      chats: { a: { items: [said], detail: parent }, b: { items: [said, over, { ...said, id: "u2" }, ask], detail: { ...sub, harness: "codex" } } } as never,
    });
    render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /></MemoryRouter>);
    screen.getByRole("button", { name: /Allow/ });
  });

  it("a new flow goes where the main one works", () => {
    const deep = { ...sub, id: "c", parent: "b", space: "/trees/c" };
    useWork.setState({ sessions: [parent, sub, deep, { ...sub, id: "d", parent: "gone" }] as Session[] });
    expect(["c", "a", "d", "?"].map((id) => mainFlow(id)?.id)).toEqual(["a", "a", "d", undefined]);
  });

  it("shows how a flow ended after the person saw it", () => {
    render(<><StateIcon state="idle" ended="failed" /><StateIcon state="idle" ended="cancelled" /><StateIcon state="idle" ended="end_turn" /><StateIcon state="working" ended="failed" /></>);
    expect(screen.getAllByRole("img").map((icon) => icon.getAttribute("aria-label"))).toEqual(["Failed", "Stopped", "Done", "Working"]);
  });
});
