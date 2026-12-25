import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item } from "@/features/work/types";

const api = vi.hoisted(() => ({ filled: [] as unknown[][], done: (_: unknown) => {} }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    if (name === "fillForm") { api.filled.push(args); return Promise.resolve(); }
    if (name === "attach") return new Promise((done) => { api.done = done; });
    return Promise.resolve(name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : {});
  } }),
}));
const chat: ChatDetail = {
  id: "a", kind: "agent", space: "/demo", state: "blocked", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const field = (id: string, text: string) => ({ id, text, label: null, default: null, type: "string", of: null, secret: false, required: false, options: [] });
const items = (id: string) => [
  { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] },
  { id, kind: "form", at: 1, text: "", fields: [field("one", "What does it look like?"), field("two", "What is the name?")], answer: null },
] as unknown as Item[];
beforeEach(() => {
  api.filled = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = (form: string) => {
  useWork.setState({ link: "open", listed: true, sessions: [chat], chats: { a: { items: items(form), detail: chat } }, gone: [], plans: [] });
  return render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /></MemoryRouter>);
};
const chooseFile = (container: HTMLElement) =>
  fireEvent.change(container.querySelector("form fieldset input[type=file]")!, { target: { files: [new File(["x"], "screen.png")] } });

it("keeps the other answer that was written while a file went up", async () => {
  const { container } = show("f1");
  chooseFile(container);
  fireEvent.change(screen.getByLabelText("What is the name?"), { target: { value: "Ana" } });
  expect((screen.getByLabelText("What is the name?") as HTMLInputElement).value).toBe("Ana");
  await act(async () => { api.done({ id: "1", name: "screen.png", path: "/files/1/screen.png" }); });
  await waitFor(() => expect((screen.getByLabelText("What does it look like?") as HTMLInputElement).value).toBe("/files/1/screen.png"));
  expect((screen.getByLabelText("What is the name?") as HTMLInputElement).value).toBe("Ana");
});

it("does not send the answer without a file that still goes up", async () => {
  const { container } = show("f2");
  fireEvent.change(screen.getByLabelText("What does it look like?"), { target: { value: "See this:" } });
  chooseFile(container);
  fireEvent.submit(container.querySelector("form")!);
  await act(async () => {});
  expect(api.filled).toEqual([]);
});
