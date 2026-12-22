import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { goTo } from "@/features/work/Find";
import { Follow } from "@/features/work/follow";
import { Transcript } from "@/features/work/Transcript";
import type { Item } from "@/features/work/types";

vi.mock("@/features/work/api", () => ({ reason: String, api: new Proxy({}, { get: () => () => Promise.resolve({}) }) }));

const text = (id: string, said: string) => ({ id, at: 1, kind: "assistant", text: said });
const step = (id: string) => ({ id, at: 1, kind: "tool", title: `Read ${id}`, tool: "read", status: "completed" });
const user = (id: string) => ({ id, at: 1, kind: "user", text: `message ${id}`, files: [], images: [] });
const end = (id: string, reason = "end_turn") => ({ id: `${id}-end`, at: 1, kind: "turn_end", reason, seconds: 5, files: [], before: null, after: null });
const turn = (id: string, reason?: string) => [
  user(id), text(`${id}1`, `look ${id}`), step(`${id}2`), text(`${id}3`, `found ${id}`), step(`${id}4`), text(`${id}5`, `answer ${id}`), end(id, reason),
] as unknown as Item[];
const draw = (items: Item[]) => <div data-flow="c"><Transcript items={items} session="c" space="/demo" working={false} /></div>;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("CSS", { escape: String });
  HTMLElement.prototype.animate = vi.fn() as never;
  Range.prototype.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the way to an answer", () => {
  it("is one line that opens", () => {
    render(draw([...turn("a"), ...turn("b", "cancelled")]));
    screen.getByText("answer a");
    expect(screen.queryByText("look a")).toBeNull();
    screen.getByText("look b");  // One that was stopped has no answer.
    const row = screen.getByRole("button", { name: "Read 2 files" });
    fireEvent.click(row);
    screen.getByText("look a");
    screen.getByText("Read a2");
    fireEvent.click(row);
    expect(screen.queryByText("found a")).toBeNull();
  });

  it("stays open while the person follows it, until they write again", () => {
    const { rerender } = render(draw(turn("a").slice(0, 3)));
    rerender(draw(turn("a")));
    screen.getByText("look a");
    rerender(draw([...turn("a"), user("b") as unknown as Item]));
    expect(screen.queryByText("look a")).toBeNull();
    screen.getByText("answer a");
  });

  it("opens for what was found in it", async () => {
    render(draw(turn("a")));
    act(() => goTo("c", "a3", "found"));
    await waitFor(() => screen.getByText("found a"));
  });

  it("stays where it was clicked when it opens", () => {
    let grown = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(heard: () => void) { grown = heard; } observe() {} disconnect() {} });
    const { container } = render(<Follow>{draw(turn("a"))}</Follow>);
    const area = container.querySelector(".overflow-y-auto")!;
    const height = (scrollHeight: number) => Object.defineProperty(area, "scrollHeight", { value: scrollHeight, configurable: true });
    height(900);
    grown();
    expect(area.scrollTop).toBe(900);
    fireEvent.click(screen.getByRole("button", { name: "Read 2 files" }));
    height(1500);
    act(() => grown());
    expect(area.scrollTop).toBe(900);
    screen.getByRole("button", { name: "Latest" });
  });

  it("keeps a single group of steps as it is", () => {
    render(draw([user("a"), step("a1"), step("a2"), text("a3", "answer a"), end("a")] as unknown as Item[]));
    screen.getByText("Read a1");
  });
});
