import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useLayout } from "@/features/work/layout";
import { useSessionItems } from "@/features/work/SessionMenu";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item, Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    const answers: Record<string, unknown> = {
      newChat: { id: "run", kind: "agent", space: "/demo", state: "idle", title: "New flow", harness: "workflow:release" },
      files: { files: [] }, workflows: [], spaces: { spaces: [], suggested: [] }, agents: [],
    };
    return Promise.resolve(answers[name] ?? {});
  } }),
}));

const flow = (over: Partial<ChatDetail> = {}): ChatDetail => ({
  id: "a", kind: "agent", space: "/trees/side", state: "idle", title: "Ship it", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null, ...over,
});
beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useDrafts.setState({ drafts: {} });
  useLayout.setState({ space: "/trees/side", desks: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows a workflow that the agent saved, ready to run in the folder that has it", async () => {
  const items: Item[] = [
    { id: "u", at: 0, kind: "user", text: "Make a workflow of it", files: [], images: [] },
    { id: "t", at: 1, kind: "tool", title: "Save a workflow", tool: "flow", name: "save_workflow", status: "completed" },
    { id: "w", at: 2, kind: "workflow", name: "release", text: "Ship a version", space: "/demo", steps: 4 },
  ];
  useWork.setState({ link: "open", listed: true, sessions: [flow()], gone: [], plans: [], chats: { a: { items, detail: flow() } } });
  render(<MemoryRouter><ChatPane id="a" space="/trees/side" pane="x" focused visible /></MemoryRouter>);
  const card = screen.getByRole("group", { name: "Workflow release" });
  within(card).getByText("4 steps");
  within(card).getByText("Ship a version");
  expect(screen.queryByText("Save a workflow")).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: "Run it…" }));
  await waitFor(() => expect(calls.list.find((c) => c[0] === "newChat")?.[1]).toMatchObject({ space: "/demo", harness: "workflow:release" }));
  fireEvent.click(within(card).getByRole("button", { name: "Open the file" }));
  expect(useLayout.getState().desks["/demo"].tabs.some((tab) => JSON.stringify(tab).includes(".atelier/conduits/release/conduit.yaml"))).toBe(true);
});

function Menu({ session }: { session: Session }) {
  const { items } = useSessionItems(session);
  return items.map((item) => item && <button key={item.label} type="button" onClick={item.onSelect}>{item.label}</button>);
}

it("asks the agent for a workflow of a flow that has something in it", () => {
  const { unmount } = render(<Menu session={flow({ title: "New flow" })} />);
  expect(screen.queryByRole("button", { name: "Make a workflow of it" })).toBeNull();
  unmount();
  render(<Menu session={flow()} />);
  fireEvent.click(screen.getByRole("button", { name: "Make a workflow of it" }));
  expect(useDrafts.getState().drafts.a.text).toMatch(/^Make an Atelier workflow of what we did here/);
});
