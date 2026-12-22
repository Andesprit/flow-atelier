import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChangesPane } from "@/features/work/ChangesPane";
import { filesChanged, useData } from "@/features/work/data";
import { followAt, makeEditor } from "@/features/work/editor";
import { panes, useLayout } from "@/features/work/layout";
import { askMove, MoveDialog } from "@/features/work/Move";
import { follow, nameAt, PlacesDialog } from "@/features/work/Places";
import type { ChangedFile, Session, Space } from "@/features/work/types";

const calls = vi.hoisted(() => ({ list: [] as unknown[][], files: [] as unknown[], word: {} as unknown }));
const session = { id: "c", kind: "agent", space: "/demo", state: "idle", title: "Fix the login", harness: "codex" } as Session;
const spaces: Space[] = [
  { path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [{ path: "/tree", branch: "fix", name: "fix", managed: true }] },
  { path: "/other", name: "other", branch: "main", git: true, home: false, worktrees: [] },
  { path: "/none", name: "No project", branch: null, git: false, home: false, worktrees: [] },
];
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    calls.list.push([name, ...args]);
    return Promise.resolve({
      changes: { files: calls.files }, diff: { patch: "@@ -1 +1 @@\n-a\n+b\n" }, spaces: { spaces, suggested: [] },
      word: calls.word, moveChat: { ...session, space: args[1] ?? "/new" },
    }[name] ?? {});
  } }),
}));
const called = (name: string) => calls.list.filter((c) => c[0] === name);
beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.seen([{ isIntersecting: true }]); }
    disconnect() {}
  });
  Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  useData.setState({ spaces });
  useLayout.setState({ space: "/demo", desks: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("moving a flow", () => {
  it("offers the places of its repository, and shows it where it went", async () => {
    useLayout.getState().show("/demo", { kind: "chat", ref: "c" });
    render(<MoveDialog />);
    act(() => askMove(session));
    expect(screen.queryByRole("button", { name: /other/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^fix/ }));
    await waitFor(() => expect(useLayout.getState().space).toBe("/tree"));
    expect(called("moveChat")).toEqual([["moveChat", "c", "/tree", true]]);
    const { desks } = useLayout.getState();
    expect(desks["/demo"].tabs).toEqual([]);
    expect(panes(desks["/tree"].tabs[0].root)[0].view).toEqual({ kind: "chat", ref: "c" });
  });

  it("can leave the changes, and make a worktree", async () => {
    render(<MoveDialog />);
    act(() => askMove(session));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /A new worktree/ }));
    await waitFor(() => expect(called("moveChat")).toEqual([["moveChat", "c", null, false]]));
  });

  it("lets a flow without a project go anywhere", () => {
    render(<MoveDialog />);
    act(() => askMove({ ...session, space: "/none" }));
    expect(screen.getByRole("button", { name: /other/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /A new worktree/ })).toBeNull();
  });
});

describe("a name in the code", () => {
  const hit = (path: string, line: number) => ({ path, line, text: "def load(path):" });
  const shown = () => Object.values(useLayout.getState().desks).flatMap((d) => d.tabs).flatMap((t) => panes(t.root)).map((p) => p.view);

  it("leads to its only definition, or to a choice", async () => {
    render(<PlacesDialog />);
    calls.word = { defines: true, hits: [hit("lib/a.py", 3)] };
    await act(() => follow("/demo", "load", "app.py", 9));
    expect(shown()).toMatchObject([{ kind: "file", ref: "lib/a.py", line: 3 }]);
    calls.word = { defines: false, hits: [hit("lib/a.py", 3), hit("b.py", 7)] };
    await act(() => follow("/demo", "load", "app.py", 9));
    expect(screen.getByText("Where it is used")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /b\.py/ }));
    expect(shown()).toMatchObject([{ ref: "lib/a.py" }, { ref: "b.py", line: 7 }]);
    expect(screen.queryByText("Where it is used")).toBeNull();
  });

  it("is what the click is on, with the key held", () => {
    const text = document.createTextNode("return load_all(path)");
    Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode: text, offset: 9 }) });
    const click = { clientX: 1, clientY: 1, metaKey: false, ctrlKey: true };
    expect(nameAt(click)).toBe("load_all");
    expect(nameAt({ ...click, ctrlKey: false })).toBeUndefined();
    Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode: text, offset: 21 }) });
    expect(nameAt(click)).toBeUndefined();
  });

  it("can be followed from the cursor in the editor", () => {
    const view = makeEditor({ parent: document.body, text: "one\nload(two)", path: "a.py", onChange() {}, onSave() {}, onFollow() {} });
    const heard: unknown[] = [];
    expect(followAt(view, 6, (...what) => heard.push(what))).toBe(true);
    expect(followAt(view, 13, (...what) => heard.push(what))).toBe(false);
    expect(heard).toEqual([["load", 2]]);
    view.destroy();
  });
});

describe("files a person has viewed", () => {
  const file = (over: Partial<ChangedFile> = {}): ChangedFile => ({ path: "a.py", oldPath: null, status: "M", added: 1, removed: 1, ...over } as ChangedFile);

  it("fold, and open again when they change", async () => {
    calls.files = [file(), file({ path: "b.py" })];
    render(<ChangesPane space="/demo" repo="." visible />);
    const box = await screen.findByLabelText<HTMLInputElement>("Viewed a.py");
    const fold = () => screen.getByRole("button", { name: /a\.py/, expanded: !box.checked });
    fold();
    fireEvent.click(box);
    fold();
    expect(screen.getByText(/2 files, 1 viewed/)).toBeTruthy();
    calls.files = [file({ added: 5 }), file({ path: "b.py" })];
    act(() => filesChanged());
    await waitFor(() => expect(box.checked).toBe(false));
    fold();
  });
});
