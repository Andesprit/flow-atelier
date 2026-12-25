import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Palette } from "@/features/work/Palette";
import { stepRows } from "@/features/work/ui";

vi.mock("@/features/work/api", () => ({ reason: String, api: new Proxy({}, { get: () => () => Promise.resolve([]) }) }));

const touch = { on: false };
beforeEach(() => {
  touch.on = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("coarse") && touch.on, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const page = (shown: boolean, front = true) => (
  <MemoryRouter>
    <section data-pane="a" data-front={front || undefined}><textarea aria-label="Message" /></section>
    <Palette mode={shown ? "all" : null} onClose={() => {}} commands={[]} space="/demo" />
  </MemoryRouter>
);

it("gives the focus back to the message box after a dialog", async () => {
  const { rerender } = render(page(false));
  const box = screen.getByLabelText("Message");
  box.focus();
  rerender(page(true));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
  rerender(page(false));
  await waitFor(() => expect(document.activeElement).toBe(box));
});

it("leaves the focus alone where another pane is in front now, and on a phone", async () => {
  for (const phone of [false, true]) {
    touch.on = phone;
    const { rerender, unmount } = render(page(false));
    screen.getByLabelText("Message").focus();
    rerender(page(true));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
    rerender(page(false, phone));
    await new Promise((done) => setTimeout(done, 20));
    expect(document.activeElement).toBe(document.body);
    unmount();
  }
});

it("goes through the rows of a list with the arrow keys", () => {
  const open = vi.fn();
  render(
    <aside tabIndex={-1} aria-label="Files" onKeyDown={stepRows}>
      <div role="treeitem" aria-expanded={false}><button type="button" data-row="" onClick={open}>src</button></div>
      <button type="button">Actions</button>
      <button type="button" data-row="">app.py</button>
    </aside>,
  );
  const side = screen.getByLabelText("Files");
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  side.focus();
  press("ArrowDown");
  expect(document.activeElement!.textContent).toBe("src");
  press("ArrowLeft");
  expect(open).not.toHaveBeenCalled();
  press("ArrowRight");
  expect(open).toHaveBeenCalledOnce();
  press("ArrowDown");
  press("ArrowDown");
  expect(document.activeElement!.textContent).toBe("app.py");
  press("ArrowUp");
  expect(document.activeElement!.textContent).toBe("src");
});
