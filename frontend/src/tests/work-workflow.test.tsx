import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useLayout } from "@/features/work/layout";
import { useSessionItems } from "@/features/work/SessionMenu";
import { useWork } from "@/features/work/store";
import { TurnIntoDialog } from "@/features/work/TurnInto";
import type { ChatDetail, Item, Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    const answers: Record<string, unknown> = {
      newChat: { id: "run", kind: "agent", space: "/demo", state: "idle", title: "New flow", harness: "workflow:release" },
      files: { files: [] }, workflows: [], spaces: { spaces: [] }, agents: [],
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

it("asks what differs, and has the agent make a workflow of the whole flow", async () => {
  const { unmount } = render(<Menu session={flow({ title: "New flow" })} />);
  expect(screen.queryByRole("button", { name: "Turn into a workflow" })).toBeNull();
  unmount();
  const sub = flow({ id: "sub", parent: "a", title: "Script" });
  useWork.setState({ link: "open", listed: true, sessions: [flow(), sub], gone: [], plans: [], chats: {} });
  render(<><Menu session={flow()} /><TurnIntoDialog /></>);
  fireEvent.click(screen.getByRole("button", { name: "Turn into a workflow" }));
  const dialog = within(await screen.findByRole("dialog"));
  dialog.getByText(/codex reads everything that was done here, also in its subflow/);
  fireEvent.change(dialog.getByLabelText(/What will be different each time/), { target: { value: " The topic " } });
  fireEvent.click(dialog.getByRole("button", { name: "Make the workflow" }));
  await waitFor(() => expect(calls.list.filter((c) => c[0] === "turnInto")).toEqual([["turnInto", "a", "The topic"]]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("offers it where a flow ended, and not in a subflow or after it was made", () => {
  const items = (over: Partial<Extract<Item, { kind: "user" }>> = {}): Item[] => [
    { id: "u", at: 0, kind: "user", text: "Make a film", files: [], images: [], ...over },
    { id: "a1", at: 1, kind: "assistant", text: "Done." },
    { id: "e", at: 2, kind: "turn_end", reason: "end_turn", seconds: 3, before: null, after: null, files: [] },
  ];
  const offered = (detail: ChatDetail, list: Item[]) => {
    useWork.setState({ link: "open", listed: true, sessions: [detail], gone: [], plans: [], chats: { a: { items: list, detail } } });
    const { unmount } = render(<MemoryRouter><ChatPane id="a" space="/trees/side" pane="x" focused visible /></MemoryRouter>);
    const found = !!screen.queryByRole("button", { name: "Turn into a workflow" });
    unmount();
    return found;
  };
  expect(offered(flow(), items())).toBe(true);
  expect(offered(flow({ state: "failed" }), items())).toBe(true);
  expect(offered(flow({ parent: "p" }), items())).toBe(false);
  expect(offered(flow({ harness: "workflow:release" }), items())).toBe(false);
  expect(offered(flow(), items({ makes: true }))).toBe(false);
});
