import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { goTo } from "@/features/work/Find";
import { Follow } from "@/features/work/follow";
import { Transcript } from "@/features/work/Transcript";
import type { Item } from "@/features/work/types";

vi.mock("@/features/work/api", () => ({ reason: String, api: new Proxy({}, { get: () => () => Promise.resolve({}) }) }));

const text = (id: string, said: string) => ({ id, at: 1, kind: "assistant", text: said });
const step = (id: string, more = {}) => ({ id, at: 1, kind: "tool", title: `Read ${id}`, tool: "read", status: "completed", ...more });
const user = (id: string) => ({ id, at: 1, kind: "user", text: `message ${id}`, files: [], images: [] });
const end = (id: string, reason = "end_turn") => ({ id: `${id}-end`, at: 1, kind: "turn_end", reason, seconds: 5, files: [], before: null, after: null });
const turn = (id: string, reason?: string) => [
  user(id), text(`${id}1`, `look ${id}`), step(`${id}2`), text(`${id}3`, `found ${id}`), step(`${id}4`), text(`${id}5`, `answer ${id}`), end(id, reason),
] as unknown as Item[];
const draw = (items: unknown[], working = false) => (
  <div data-flow="c"><Transcript items={items as Item[]} session="c" space="/demo" working={working} /></div>
);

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
    render(draw([user("a"), step("a1"), step("a2"), text("a3", "answer a"), end("a")]));
    screen.getByText("Read a1");
  });

  it("ends before what failed after the last words", () => {
    render(draw([user("a"), text("a1", "I look"), step("a2"), text("a3", "I fixed it"), step("a4"), text("a5", "Now the tests"),
      step("a6", { tool: "execute", title: "npm test", status: "failed", exitCode: 1, command: "npm test" }), end("a")]));
    screen.getByText(/exit 1|failed/i);
  });

  it("counts the steps that come in with earlier messages", () => {
    const steps = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => step(`s${from + i}`));
    const rest = [text("t1", "x"), step("m1"), text("t2", "y"), step("m2"), text("t3", "done"), end("a")];
    const { rerender } = render(draw([...steps(150, 160), ...rest]));
    screen.getByRole("button", { name: "Read 12 files" });
    rerender(draw([user("a"), ...steps(0, 160), ...rest]));
    screen.getByRole("button", { name: "Read 162 files" });
  });

  it("does not move the page while the next answer comes in", () => {
    const talk = Array.from({ length: 12 }, (_, i) => [user(`q${i}`), text(`a${i}`, `answer ${i}`), end(`q${i}`)]).flat();
    const long = Array.from({ length: 40 }, (_, i) => [text(`w${i}`, `word ${i}`), step(`s${i}`)]).flat();
    const { rerender } = render(draw([...talk, user("big"), ...long], true));  // Opened while the agent works.
    const done = [...talk, user("big"), ...long, text("fin", "the end"), end("big")];
    rerender(draw(done, true));
    rerender(draw([...done, user("next")], true));
    const top = () => document.querySelector("[data-flow]")!.textContent!.match(/answer \d+|message q\d+/)?.[0];
    const before = top();
    rerender(draw([...done, user("next"), ...long.slice(0, 6).map((i) => ({ ...i, id: `n${i.id}` }))], true));
    expect(top()).toBe(before);
  });
});

it("says which other flows worked in the folder, and before an undo", () => {
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  const file = { path: "app.py", status: "M", added: 1, removed: 0 };
  render(draw([user("a"), text("a1", "Done"), { ...end("a"), files: [file], beside: ["Test it"] }]));
  screen.getByText(/“Test it” worked in this folder at the same time/);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(ask.mock.calls[0][0]).toContain("“Test it”");
  ask.mockRestore();
});
