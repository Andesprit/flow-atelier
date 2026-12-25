import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { setDraft, useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";

const sent = vi.hoisted(() => ({ list: [] as { id: string; text: string }[], answer: (): Promise<unknown> => Promise.resolve() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    if (name === "sendMessage") { sent.list.push(args[1] as { id: string; text: string }); return sent.answer(); }
    return Promise.resolve(name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : {});
  } }),
}));
const chat: ChatDetail = {
  id: "a", kind: "agent", space: "/demo", state: "idle", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: true, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const said: Item = { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] };
const link = (now: "open" | "lost") => act(() => useWork.setState({ link: now }));
beforeEach(() => {
  sent.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
  useWork.setState({ link: "open", listed: true, sessions: [chat], chats: { a: { items: [said], detail: chat } }, gone: [], plans: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = () => render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /></MemoryRouter>);
/** What another tab of the browser writes: a draft of some other flow. */
async function otherTabWrites() {
  const name = "atelier.work.drafts";
  const stored = JSON.parse(localStorage.getItem(name)!);
  stored.state.drafts.b = { text: "typed in the other tab", images: [] };
  localStorage.setItem(name, JSON.stringify(stored));
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: name })); });
}

it("still goes later when another tab wrote something while it was being sent", async () => {
  useDrafts.setState({ drafts: { a: { text: "Fix it", images: [] } } });
  show();
  sent.answer = () => new Promise(() => {});
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(sent.list).toHaveLength(1));
  await otherTabWrites();
  await link("lost");
  await act(async () => {});
  sent.answer = () => Promise.resolve();
  await link("open");
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(sent.list).toHaveLength(2);
});

it("still goes later with a picture when another tab wrote something meanwhile", async () => {
  useDrafts.setState({ drafts: { a: { text: "Fix it", images: [{ mime: "image/png", data: "AAAA" }] } } });
  show();
  await link("lost");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText(/sent as soon as it is back/);
  await otherTabWrites();
  sent.answer = () => Promise.resolve();
  await link("open");
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(sent.list).toHaveLength(1);
});

it("says so when the text was changed while it was being sent", async () => {
  vi.mocked(toast.error).mockClear();
  useDrafts.setState({ drafts: { a: { text: "Fix it", images: [] } } });
  show();
  sent.answer = () => new Promise(() => {});
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(sent.list).toHaveLength(1));
  act(() => setDraft("a", { text: "Fix it and test it" }));
  await link("lost");
  await act(async () => {});
  expect(!!screen.queryByText(/sent as soon as it is back/) || vi.mocked(toast.error).mock.calls.length > 0).toBe(true);
});
