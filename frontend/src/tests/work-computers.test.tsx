import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useAttention } from "@/features/work/attention";
import { askConnect, ConnectDialog } from "@/features/work/Computers";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { Sidebar } from "@/features/work/Sidebar";
import { useWork } from "@/features/work/store";
import type { Computer, Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  computerUrl: (id: string, flow?: string) => `/computers/${id}/open?flow=${flow}`,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve(name === "addComputer" ? { name: "Attic" } : {});
  } }),
}));
vi.mock("@/hooks/useRunNotifications", () => ({ notificationsOn: () => true }));

const flow = (id: string, more: Partial<Session> = {}): Session =>
  ({ id, kind: "agent", space: "api", state: "idle", title: `Flow ${id}`, createdAt: 1, updatedAt: 1, ...more });
const attic = (flows: Session[], state: Computer["state"] = "open"): Computer => ({ id: "x", name: "Attic", url: "http://attic:8470", state, flows });

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  useData.setState({ spaces: [] });
  useLayout.setState({ space: null, desks: {}, folded: [] });
  useWork.setState({ sessions: [], computers: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("another computer in the list", () => {
  it("shows its flows, each a link to that computer's own page", () => {
    useWork.setState({ computers: [attic([flow("a"), flow("b", { parent: "a", state: "blocked" })])] });
    render(<Sidebar />);
    const row = screen.getByRole("link", { name: /Flow a/ });
    expect(row.getAttribute("href")).toBe("/computers/x/open?flow=a");
    expect([row.getAttribute("target"), row.getAttribute("rel")]).toEqual(["_blank", "noopener"]);
    // Its subflow has no line of its own, but what it needs shows.
    expect(screen.queryByRole("link", { name: /Flow b/ })).toBeNull();
    expect(row.querySelector("svg")!.getAttribute("aria-label")).toMatch(/need/i);
    fireEvent.click(screen.getByRole("button", { name: "Attic" }));
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the newest ones and those that need the person", () => {
    const many = Array.from({ length: 12 }, (_, i) => flow(String(i), { createdAt: 20 - i, state: i === 11 ? "failed" : "idle" }));
    useWork.setState({ computers: [attic(many)] });
    render(<Sidebar />);
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("title"))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 11].map((n) => `Flow ${n}, in api`));
    fireEvent.click(screen.getByRole("button", { name: "3 more" }));
    expect(screen.getAllByRole("link")).toHaveLength(12);
  });

  it("says when it does not answer", () => {
    useWork.setState({ computers: [attic([flow("a")], "away")] });
    render(<Sidebar />);
    screen.getByText("Away");
    screen.getByRole("link", { name: /Flow a/ });
  });
});

it("connects with a link, or with an address and a code", async () => {
  render(<ConnectDialog />);
  act(() => askConnect());
  const box = screen.getByLabelText("Link or address");
  fireEvent.change(box, { target: { value: "attic.local" } });
  fireEvent.change(screen.getByLabelText("Code"), { target: { value: "ABCD2345" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(calls.list).toEqual([["addComputer", "attic.local", "ABCD2345"]]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  act(() => askConnect());
  fireEvent.change(screen.getByLabelText("Link or address"), { target: { value: "http://attic.local:8470/pair#WXYZ2345" } });
  expect(screen.queryByLabelText("Code")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(calls.list[1]).toEqual(["addComputer", "http://attic.local:8470/pair#WXYZ2345", ""]));
});

it("tells the person when a flow there needs them, and leads there", () => {
  const notices: { title: string; body?: string; onclick?: () => void }[] = [];
  vi.stubGlobal("Notification", class {
    onclick?: () => void;
    constructor(public title: string, { body }: { body?: string }) { notices.push(this as never); Object.assign(this, { body }); }
    close() {}
  });
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  useWork.setState({ computers: [attic([flow("a", { state: "working" })])] });
  const Watch = () => { useAttention(); return null; };
  render(<Watch />);
  act(() => useWork.setState({ computers: [attic([flow("a", { state: "blocked" })])] }));
  expect(notices.map(({ title, body }) => [title, body])).toEqual([["Flow a needs you", "On Attic"]]);
  notices[0].onclick!();
  expect(opened).toHaveBeenCalledWith("/computers/x/open?flow=a", "_blank", "noopener");
  vi.restoreAllMocks();
});
