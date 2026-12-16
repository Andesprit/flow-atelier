// @vitest-environment jsdom
//
// Opening a conduit in the Designer, editing one thing and saving keeps every
// other field. The fixture is shared with tests/test_api/test_designer_round_trip.py,
// which proves that it is what the API serves for a conduit using every task
// field, and that sending it back with one edit stores only that edit.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConduitProvider } from "@/services/ConduitProvider";
import { Designer } from "@/features/designer/Designer";
import { clearConduitCache } from "@/services/conduits";

const served = JSON.parse(
  readFileSync(resolve(__dirname, "../../../tests/fixtures/designer_round_trip.json"), "utf8"),
);

beforeAll(() => {
  // jsdom ships none of the layout APIs ReactFlow and the responsive layout need.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  (globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly ??= class {
    m22 = 1;
  };
  HTMLElement.prototype.scrollIntoView ??= () => {};
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }),
  });
});

const patches: unknown[] = [];
beforeEach(() => {
  localStorage.clear();
  clearConduitCache();
  patches.length = 0;
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return new Response(JSON.stringify([{ ...served, run_path: "/p" }]));
    patches.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(served));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  render(
    <MemoryRouter>
      <ConduitProvider>
        <Designer />
      </ConduitProvider>
    </MemoryRouter>,
  );
  await act(async () => {});
  fireEvent.click(screen.getByTestId("open-conduit"));
  fireEvent.click(await screen.findByText("every_field"));
}
const select = (name: string) =>
  fireEvent.click(screen.getAllByTestId("task-node").find((n) => n.textContent?.includes(name))!);

type WireTask = Record<string, unknown> & { tasks?: WireTask[] | null };
const UNSET: Record<string, unknown> = { on_exhaust: "complete", on_failed_try: "retry", repeat: 1 };

/** The fields a task sets, its inline body's included. */
const fieldsSet = (task: WireTask): string[] => [
  ...Object.keys(task).filter((key) => {
    const value = task[key];
    if (value === UNSET[key]) return false;
    return typeof value === "object" ? Object.keys(value ?? {}).length > 0 : Boolean(value);
  }),
  ...(task.tasks ?? []).flatMap(fieldsSet),
];

describe("designer round trip", { timeout: 30_000 }, () => {
  it("saves every field of every task after an edit to one of them", async () => {
    await open();
    select("ask");
    fireEvent.change(screen.getByDisplayValue("ask a person"), { target: { value: "ask the owner" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("designer-save"));
    });
    const expected = structuredClone(served);
    expected.tasks.find((t: WireTask) => t.name === "ask").description = "ask the owner";
    expect(patches).toEqual([expected]);
  });

  it("previews every field a task sets", async () => {
    await open();
    fireEvent.click(screen.getByTestId("preview-yaml"));
    const [, tasks] = screen.getByTestId("yaml-contents").textContent!.split("\ntasks:\n");
    const shown = new Set(tasks.match(/[a-z_]+(?=:)/g));
    const missing = served.tasks.flatMap(fieldsSet).filter((key: string) => !shown.has(key));
    expect(missing).toEqual([]);
  });
});
