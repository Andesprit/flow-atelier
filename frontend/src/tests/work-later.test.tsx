import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { LaterDialogs, sayWhen, showPlans } from "@/features/work/Later";
import { connect, useWork } from "@/features/work/store";
import type { ChatDetail, Item, Planned } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name).map(([, ...args]) => args);

const detail: ChatDetail = {
  id: "a", kind: "agent", space: "/demo", state: "idle", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [{ id: "model", name: "Model", category: null, current: "big", choices: [] }], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const plan = (over: Partial<Planned> = {}): Planned => ({
  id: "p", text: "Go on", at: Date.now() / 1000 + 7200, every: null, chat: "a", space: "/demo", harness: "codex", on: true, ran: null, flow: null, error: null, ...over,
});
const said: Item = { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] };
const show = (items: Item[] = [said], plans: Planned[] = []) => {
  useWork.setState({ link: "open", listed: true, sessions: [detail], chats: { a: { items, detail } }, gone: [], plans });
  return render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /><LaterDialogs /><Toaster /></MemoryRouter>);
};

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useDrafts.setState({ drafts: { a: { text: "Look at the build", images: [] } } });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("lets the agent start as soon as the person begins to write, once", () => {
  const sent: string[] = [];
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 1; send(text: string) { sent.push(JSON.parse(text).type); } close() {} });
  const leave = connect();
  useDrafts.setState({ drafts: {} });
  show();
  const box = screen.getByLabelText("Message to the agent");
  const writes = () => sent.filter((type) => type === "writes").length;
  expect(writes()).toBe(0);
  fireEvent.change(box, { target: { value: "L" } });
  fireEvent.change(box, { target: { value: "Lo" } });
  expect(writes()).toBe(1);
  leave();
});

describe("messages for later", () => {
  it("sends what is written tomorrow, in the same flow", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Send later" }));
    fireEvent.click(screen.getByRole("button", { name: /Tomorrow morning/ }));
    await waitFor(() => expect(useDrafts.getState().drafts.a).toBeUndefined());
    const [[body]] = called("plan") as [[{ at: number; chat: string; message: { text: string } }]];
    expect(body).toMatchObject({ chat: "a", message: { text: "Look at the build" } });
    const at = new Date(body.at * 1000);
    expect([at.getHours(), at.getMinutes()]).toEqual([9, 0]);
    expect(sayWhen(body.at)).toMatch(/^tomorrow at /);
    await screen.findByText(/This will be sent tomorrow at/);
  });

  it("repeats in a new flow each time, with the same model and permissions", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Send later" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose a time or repeat it" }));
    const dialog = screen.getByRole("dialog", { name: "Send later" });
    fireEvent.change(within(dialog).getByLabelText("When"), { target: { value: "2027-01-04T08:30" } });
    fireEvent.change(within(dialog).getByLabelText("Repeat"), { target: { value: "weekday" } });
    fireEvent.click(within(dialog).getByLabelText("Each in its own worktree"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Plan it" }));
    await waitFor(() => expect(called("plan")).toHaveLength(1));
    const [[body]] = called("plan");
    expect(body).toMatchObject({
      at: new Date("2027-01-04T08:30").getTime() / 1000, every: "weekday", apart: true, space: "/demo", harness: "codex", level: "edits", picked: [["model", "big"]],
    });
    expect((body as { chat?: string }).chat).toBeUndefined();
  });

  it("shows what waits for its time above the message box", async () => {
    show([said], [plan(), plan({ id: "q", chat: null, text: "Elsewhere", every: "day" })]);
    screen.getByText("Go on");
    expect(screen.queryByText("Elsewhere")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    expect(called("sendPlan")).toEqual([["p"]]);
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const dialog = await screen.findByRole("dialog", { name: "Change this message" });
    fireEvent.change(within(dialog).getByLabelText("Message"), { target: { value: "Go on, please" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(called("changePlan")).toHaveLength(1));
    expect(called("changePlan")[0]).toMatchObject(["p", { text: "Go on, please", every: null }]);
  });

  it("lists every planned message, and pauses one that repeats", async () => {
    show([said], [plan(), plan({ id: "q", chat: null, text: "Elsewhere", every: "day", error: "The folder is gone" })]);
    showPlans();
    const dialog = await screen.findByRole("dialog", { name: "Planned messages" });
    within(dialog).getByText("The folder is gone");
    fireEvent.click(within(dialog).getByRole("button", { name: "Pause" }));
    expect(called("changePlan")).toEqual([["q", { on: false }]]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  });

  it("offers to go on when a used up subscription can be used again", async () => {
    const resets = Math.floor(Date.now() / 1000) + 5000;
    const notice: Item = { id: "n", kind: "notice", at: 2, text: "Usage limit", tone: "error", resets };
    const page = show([said, notice]);
    fireEvent.click(screen.getByRole("button", { name: /Continue by itself/ }));
    await waitFor(() => expect(called("plan")).toHaveLength(1));
    expect(called("plan")[0][0]).toMatchObject({ chat: "a", at: resets + 60 });
    page.unmount();
    // Once it is planned, or something was said after it, there is nothing left to offer.
    const after = show([said, notice], [plan({ text: "Continue where you stopped." })]);
    expect(screen.queryByRole("button", { name: /Continue by itself/ })).toBeNull();
    after.unmount();
    show([said, notice, { ...said, id: "u2" }]);
    expect(screen.queryByRole("button", { name: /Continue by itself/ })).toBeNull();
  });
});
