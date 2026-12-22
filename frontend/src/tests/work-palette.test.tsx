import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useData } from "@/features/work/data";
import { useLayout } from "@/features/work/layout";
import { Palette } from "@/features/work/Palette";
import { useWork } from "@/features/work/store";
import type { Session } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));
const session = { id: "c", kind: "agent", space: "/demo", state: "idle", title: "Fix the login", harness: "codex", updatedAt: 2 } as Session;
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve({ searchChats: [], workflows: [], files: { files: [] } }[name] ?? {});
  } }),
}));
const close = vi.fn();
const look = (flow: string | null, words: string) => {
  render(<Palette mode="all" onClose={close} commands={[]} space="/demo" flow={flow} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: words } });
  return screen.queryAllByRole("option").map((option) => option.textContent);
};
beforeEach(() => {
  calls.list = [];
  close.mockClear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }] });
  useLayout.setState({ space: "/demo", desks: {} });
  useWork.setState({ sessions: [session, { ...session, id: "old", title: "Paint the shed", archived: true }] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("does to the flow in view what its menu does", () => {
  expect(look("c", "make a copy")[0]).toMatch(/^Make a copy/);
  cleanup();
  expect(look(null, "make a copy")).toEqual([]);
});

it("renames the flow in view", async () => {
  look("c", "rename");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(close).not.toHaveBeenCalled();
  const box = screen.getByRole("combobox") as HTMLInputElement;
  expect(box.value).toBe("Rename ");
  fireEvent.change(box, { target: { value: "Rename Mend the login" } });
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Rename this flow to “Mend the login”"]);
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(calls.list.some((c) => c[1] === "c" && JSON.stringify(c).includes("Mend the login"))).toBe(true));
  expect(close).toHaveBeenCalled();
});

it("finds a flow in the archive", () => {
  expect(look("c", "paint the shed")).toEqual(["Paint the shedIn the archive"]);
});
