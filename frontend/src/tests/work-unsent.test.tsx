import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { setDraft, useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";
import { Unreachable } from "@/services/client";

const sent = vi.hoisted(() => ({ list: [] as { id: string; text: string }[], answer: (): Promise<unknown> => Promise.resolve() }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    if (name === "sendMessage") { sent.list.push(args[1] as { id: string; text: string }); return sent.answer(); }
    return Promise.resolve(name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : {});
  } }),
}));

const chat: ChatDetail = {
  id: "a", kind: "agent", space: "/demo", state: "idle", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const said: Item = { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] };
const link = (now: "open" | "lost") => act(() => useWork.setState({ link: now }));
const text = () => useDrafts.getState().drafts.a?.text;

beforeEach(() => {
  sent.list = [];
  sent.answer = () => Promise.resolve();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
  useWork.setState({ link: "open", listed: true, sessions: [chat], chats: { a: { items: [said], detail: chat } }, gone: [], plans: [] });
  useDrafts.setState({ drafts: { a: { text: "Fix it", images: [] } } });
  render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /></MemoryRouter>);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a message written without a connection", () => {
  it("waits in the box, and goes when the connection is back", async () => {
    link("lost");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/sent as soon as it is back/);
    expect(sent.list).toEqual([]);
    expect(text()).toBe("Fix it");
    link("open");
    await waitFor(() => expect(text()).toBeUndefined());
    expect(sent.list.map((one) => one.text)).toEqual(["Fix it"]);
  });

  it("goes with the same id when it may have arrived already", async () => {
    sent.answer = () => new Promise(() => {});  // The connection died under it.
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent.list).toHaveLength(1));
    link("lost");
    await screen.findByText(/sent as soon as it is back/);
    sent.answer = () => Promise.resolve();
    link("open");
    await waitFor(() => expect(text()).toBeUndefined());
    expect(sent.list).toHaveLength(2);
    expect(sent.list[0].id).toMatch(/^[0-9a-f]{32}$/);
    expect(sent.list[1].id).toBe(sent.list[0].id);
  });

  it("is tried again when only that request failed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sent.answer = () => Promise.reject(new Unreachable());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/sent as soon as it is back/);
    sent.answer = () => Promise.resolve();
    await act(() => vi.advanceTimersByTimeAsync(3100));
    await waitFor(() => expect(text()).toBeUndefined());
    expect(sent.list).toHaveLength(2);
  });

  it("stays when the person changes it or takes it back", async () => {
    link("lost");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Do not send it" }));
    expect(screen.queryByText(/sent as soon as it is back/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/sent as soon as it is back/);
    act(() => setDraft("a", { text: "Fix it, but" }));
    link("open");
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(sent.list).toEqual([]);
    expect(text()).toBe("Fix it, but");
  });
});
