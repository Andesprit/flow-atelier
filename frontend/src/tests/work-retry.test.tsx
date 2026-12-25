import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { useDrafts } from "@/features/work/actions";
import { ChatPane } from "@/features/work/ChatPane";
import { useData } from "@/features/work/data";
import { useWork } from "@/features/work/store";
import type { ChatDetail, Item, Session } from "@/features/work/types";

const server = vi.hoisted(() => ({ calls: [] as unknown[][], answers: {} as Record<string, unknown> }));
vi.mock("@/features/work/api", () => ({
  reason: String,
  api: new Proxy({}, { get: (_, name: string) => (...args: unknown[]) => {
    server.calls.push([name, ...args]);
    const answer = server.answers[name] ?? (name === "files" ? { files: [] } : name === "agents" || name === "workflows" ? [] : {});
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  } }),
}));
const called = (name: string) => server.calls.filter((c) => c[0] === name).map(([, ...args]) => args);

const detail: ChatDetail = {
  id: "a", kind: "agent", space: "/demo", state: "failed", title: "Flow a", harness: "codex", level: "edits", createdAt: 1, updatedAt: 1,
  options: [], commands: [], images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
};
const said: Item = { id: "u", kind: "user", at: 1, text: "Hello", files: [], images: [] };
const ways = [{ id: "page", name: "ChatGPT", about: "" }];
const notice: Item = { id: "n", kind: "notice", at: 2, text: "Authentication required", tone: "error", ways };
const end = { id: "e", kind: "turn_end", at: 3, reason: "failed", seconds: 1, files: [], before: null, after: null } as unknown as Item;
const show = (items: Item[], state: ChatDetail["state"] = "failed") => {
  const chat = { ...detail, state };
  useWork.setState({ link: "open", listed: true, sessions: [chat], chats: { a: { items, detail: chat } }, gone: [], plans: [] });
  return render(<MemoryRouter><ChatPane id="a" space="/demo" pane="x" focused visible /><Toaster /></MemoryRouter>);
};

beforeEach(() => {
  server.calls = [];
  server.answers = {};
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useDrafts.setState({ drafts: {} });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a message that failed", () => {
  it("offers to sign in, in the agent's own page or in a terminal beside the flow", async () => {
    show([said, notice, end]);
    server.answers.signIn = { terminal: null };
    fireEvent.click(screen.getByRole("button", { name: "Sign in: ChatGPT" }));
    await screen.findByText(/on the computer that Atelier runs on/);
    expect(called("signIn")).toEqual([["a", "page"]]);

    server.answers.signIn = { terminal: { id: "t", kind: "terminal", space: "/demo", state: "idle", title: "Sign in to codex" } as Session };
    fireEvent.click(screen.getByRole("button", { name: "Sign in: ChatGPT" }));
    await waitFor(() => expect(useWork.getState().sessions.map((s) => s.id)).toContain("t"));
  });

  it("goes again in its own place, and stays in the box when it cannot be sent", async () => {
    show([{ ...said, about: [{ id: "b", title: "Flow b" }] } as Item, notice, end]);
    fireEvent.click(screen.getByRole("button", { name: "Send the message again" }));
    await waitFor(() => expect(called("sendMessage")).toEqual([["a", { text: "Hello", files: [], images: [], about: ["b"] }]]));
    expect(called("cutChat")).toEqual([["a", "u", false]]);

    server.answers.sendMessage = new Error("offline");
    fireEvent.click(screen.getByRole("button", { name: "Send the message again" }));
    await waitFor(() => expect(useDrafts.getState().drafts.a?.text).toBe("Hello"));
  });

  it("can only go on once the agent did something, and not while it works", async () => {
    show([said, { id: "x", kind: "assistant", at: 2, text: "I changed a file" }, notice, end]);
    expect(screen.queryByRole("button", { name: "Send the message again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(called("sendMessage")).toEqual([["a", { text: "Continue where you stopped." }]]));
    cleanup();
    show([said, notice, end], "working");
    expect(screen.queryByRole("button", { name: "Send the message again" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
  });

  it("puts a workflow back in its form, since its steps may be others now", async () => {
    show([{ ...said, to: "workflow:release", inputs: { version: "2" } } as Item, notice, end]);
    fireEvent.click(screen.getByRole("button", { name: "Go back to its form" }));
    await waitFor(() => expect(useDrafts.getState().drafts.a?.inputs).toEqual({ version: "2" }));
    expect(called("cutChat")).toEqual([["a", "u", false]]);
    expect(called("sendMessage")).toEqual([]);
  });

  it("shows the page to open with its code, before and after", async () => {
    const form: Item = { id: "f", kind: "form", at: 4, text: "Enter the code ABCD", fields: [], url: "https://example.com/device", answer: null };
    show([said, notice, end, form], "blocked");
    const page = screen.getByRole("link", { name: "Open the page" });
    expect(page.getAttribute("href")).toBe("https://example.com/device");
    fireEvent.click(page);
    await waitFor(() => expect(called("fillForm")).toEqual([["a", "f", [["opened", true]]]]));
    cleanup();
    show([said, notice, end, { ...form, answer: [["opened", true]] } as Item]);
    screen.getByText(/Enter the code ABCD/);
    screen.getByRole("link", { name: "Open the page again" });
    screen.getByRole("button", { name: "Send the message again" });
  });
});
