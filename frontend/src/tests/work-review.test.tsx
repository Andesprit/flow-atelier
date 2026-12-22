import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useDrafts } from "@/features/work/actions";
import { ChangesPane } from "@/features/work/ChangesPane";
import { useLayout } from "@/features/work/layout";
import { useWork } from "@/features/work/store";
import type { Session } from "@/features/work/types";

const file = { path: "app.py", oldPath: null, status: "M", added: 1, removed: 1 };
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => () => Promise.resolve(
    name === "changes" ? { repos: ["."], repo: ".", base: "main", branch: null, files: [file] }
      : name === "diff" ? { patch: "@@ -1,3 +1,3 @@\n one\n-two\n+three\n four\n" } : {}) }),
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.seen([{ isIntersecting: true }]); }
    disconnect() {}
  });
  useLayout.setState({ space: "/demo", desks: {} });
  useDrafts.setState({ drafts: {} });
  const flow = { id: "a", kind: "agent", space: "/demo", state: "idle", title: "Fix the sum", harness: "codex", createdAt: 1, updatedAt: 1 } as Session;
  useWork.setState({ sessions: [flow] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const comment = async (line: number, text: string) => {
  fireEvent.click((await screen.findAllByRole("button", { name: `Comment on line ${line}` }, { timeout: 10_000 })).at(-1)!);
  fireEvent.change(screen.getByLabelText("Comment for the agent"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Add to flow" }));
};

it("keeps the reader in the review, and shows what was said there", async () => {
  render(<ChangesPane space="/demo" repo="" visible />);
  await comment(2, "Say five\n\nand why");
  await screen.findByText(/Say five/);
  await comment(3, "Is this needed?");
  await screen.findByText("Is this needed?");
  expect(useLayout.getState().desks["/demo"]).toBeUndefined();
  expect(useDrafts.getState().drafts.a.text).toBe("@app.py line 2: Say five\n\nand why\n> three\n\n@app.py line 3: Is this needed?\n> four");
  fireEvent.click(screen.getByRole("button", { name: "2 comments to send" }));
  await waitFor(() => expect(JSON.stringify(useLayout.getState().desks["/demo"])).toContain('"ref":"a"'));
  useDrafts.setState({ drafts: {} });  // The message was sent.
  await waitFor(() => expect(screen.queryByText("Is this needed?")).toBeNull());
  expect(screen.queryByRole("button", { name: /to send/ })).toBeNull();
});
