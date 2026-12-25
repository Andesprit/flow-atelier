import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ChatPane } from "@/features/work/ChatPane";
import type { PullRequest } from "@/features/work/api";
import { useData } from "@/features/work/data";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], request: null as unknown }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : name === "pullRequest" ? { pullRequest: calls.request } : {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name).map(([, ...args]) => args);

const request: PullRequest = {
  number: 12, title: "A discount", url: "https://github.com/o/r/pull/12", state: "OPEN", draft: false, head: "abc", review: null, conflicts: false,
  checks: [{ name: "CI / lint", state: "failed", url: null }, { name: "CI / test", state: "passed", url: null }], fix: "Please fix lint",
};
const detail = (over: Partial<ChatDetail> = {}): ChatDetail => ({
  id: "a", kind: "agent", space: "/demo", state: "idle", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null, ...over,
});
const said: Item = { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] };
const show = (found: PullRequest | null, over: Partial<ChatDetail> = {}, branch = "feat/discount") => {
  calls.request = found;
  const chat = detail(over);
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch, git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
  useWork.setState({ link: "open", listed: true, sessions: [chat], chats: { a: { items: [said], detail: chat } }, gone: [], plans: [] });
  return render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /></MemoryRouter>);
};

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the pull request of a flow", () => {
  it("is fixed or looked after with one press", async () => {
    show(request);
    await screen.findByRole("region", { name: "Pull request 12" });
    screen.getByRole("button", { name: /1 failed/ });
    fireEvent.click(screen.getByRole("button", { name: "Fix it" }));
    expect(called("sendMessage")).toEqual([["a", { text: "Please fix lint" }]]);
    fireEvent.click(screen.getByRole("button", { name: /Let the agent look after it/ }));
    expect(called("changeChat")).toEqual([["a", { minds: true }]]);
  });

  it("lets the flow go to the archive once it is merged", async () => {
    show({ ...request, state: "MERGED", fix: null });
    fireEvent.click(await screen.findByRole("button", { name: "Archive this flow" }));
    expect(called("changeChat")).toEqual([["a", { archived: true }]]);
    cleanup();
    show({ ...request, state: "MERGED", fix: null }, { state: "working" });
    await waitFor(() => expect(called("pullRequest").length).toBeGreaterThan(1));
    expect(screen.queryByRole("region", { name: "Pull request 12" })).toBeNull();
  });

  it("does not offer a fix while the agent works, and says who looks after it", async () => {
    show(request, { state: "working", minds: 12 });
    await screen.findByRole("region", { name: "Pull request 12" });
    expect(screen.queryByRole("button", { name: "Fix it" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Stop that/, pressed: true }));
    expect(called("changeChat")).toEqual([["a", { minds: false }]]);
  });

  it("is merged only after a question, at the commit on screen", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    show({ ...request, fix: null, checks: [{ name: "CI / test", state: "running", url: null }] });
    const merge = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Merge" }));
      fireEvent.click(screen.getByRole("button", { name: /Squash and merge/ }));
    };
    await merge();
    expect(called("mergePullRequest")).toEqual([]);
    await merge();
    expect(ask).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(called("mergePullRequest")).toEqual([["/demo", "", "squash", "abc", true]]));
  });

  it("is not looked for on the main branch, and a closed one is gone", async () => {
    const page = show(request, {}, "main");
    await waitFor(() => expect(called("files").length + called("agents").length).toBeGreaterThan(0));
    expect(called("pullRequest")).toEqual([]);
    page.unmount();
    show({ ...request, state: "CLOSED" });
    await waitFor(() => expect(called("pullRequest")).toHaveLength(1));
    expect(screen.queryByRole("region", { name: "Pull request 12" })).toBeNull();
  });
});
