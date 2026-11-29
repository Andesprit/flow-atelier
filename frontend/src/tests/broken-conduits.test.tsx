import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConduitProvider, useConduits } from "@/services/ConduitProvider";
import { ConduitPicker } from "@/features/dashboard/components/conduit-picker";
import { clearConduitCache, getConduitCached } from "@/services/conduits";

const GOOD = { name: "fine", description: "Works", inputs: {}, tasks: [], run_path: "/p" };
const BROKEN = {
  name: "broken_one",
  error: "conduit.yaml:2 broken_one: missing description; add description: <what this step does> here\nconduit.yaml:4 broken_one.a: unknown key 'tsk'",
};
let served: object[] = [];
const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify(served), { status: 200 }));

function Runnable() {
  return <p data-testid="runnable">{useConduits().conduits.map((c) => c.name).join(",")}</p>;
}
const onSelect = vi.fn();
const open = async (list: object[]) => {
  served = list;
  render(
    <MemoryRouter>
      <ConduitProvider>
        <ConduitPicker selected="" onSelect={onSelect} />
        <Runnable />
      </ConduitProvider>
    </MemoryRouter>,
  );
  return screen.findByTestId("broken-conduits");
};

beforeEach(() => {
  clearConduitCache();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a conduit whose file does not load", () => {
  it("is listed with every line of its error and cannot be picked", async () => {
    const list = await open([GOOD, BROKEN]);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/conduits\?broken=true$/);
    expect(list.textContent).toContain("broken_one");
    expect(within(list).getByText(/missing description/).textContent).toBe(BROKEN.error);
    expect(within(list).queryAllByRole("button")).toEqual([]);
    fireEvent.click(within(list).getByText("broken_one"));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /fine/ })).toBeTruthy();
  });

  it("is not offered anywhere a conduit can be run from", async () => {
    await open([GOOD, BROKEN]);
    expect(screen.getByTestId("runnable").textContent).toBe("fine");
    expect(getConduitCached("broken_one")).toBeUndefined();
    expect(getConduitCached("fine")?.name).toBe("fine");
  });

  it("is listed when it is the only one", async () => {
    const list = await open([BROKEN]);
    expect(list.textContent).toContain("broken_one");
  });
});
