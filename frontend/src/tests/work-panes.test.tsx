import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useDrafts, usePrefs, useStash } from "@/features/work/actions";
import { ChangesPanel } from "@/features/work/ChangesPanel";
import { ChatPane } from "@/features/work/ChatPane";
import { CommandMenu } from "@/features/work/Commands";
import { useData } from "@/features/work/data";
import { focusedPane, panes, useLayout } from "@/features/work/layout";
import { RunPane } from "@/features/work/RunPane";
import { useWork } from "@/features/work/store";
import type { ChatDetail, FormField, FormItem, Item, RunDetail, StepItem } from "@/features/work/types";
import { WorkflowPane } from "@/features/work/WorkflowPane";

const calls = vi.hoisted(() => ({ list: [] as unknown[][] }));

vi.mock("@/features/work/api", () => {
  const answers: Record<string, unknown> = {
    files: { files: ["src/app.py", "README.md"], truncated: false },
    agents: [{ id: "codex", available: true, installed: true }],
    unqueue: { id: "q1", text: "Earlier words", images: [] },
    newChat: { id: "n", kind: "agent", space: "/demo", state: "idle", title: "New flow" },
    changes: {
      repos: ["."], repo: ".", base: "main", branch: { name: "main", upstream: null, ahead: 0, behind: 0 },
      files: [{ path: "new.py", oldPath: "old.py", status: "R", added: 0, removed: 0 }],
    },
    commit: { commit: "abcdef123", pushed: null, pushError: null },
    discard: { snapshot: "s", paths: ["old.py", "new.py"] },
    writeCommitMessage: { message: "Rename the module" },
    branches: { branches: ["main", "work"], remote: ["theirs"], base: "main", trees: [{ path: "/trees/work", branch: "work" }] },
    commits: [{ id: "c0ffee1234", parent: "p", author: "Ann", at: 0, subject: "Count to three", pushed: false }],
    commitFiles: { before: "p", after: "c0ffee1234", files: [] },
    item: { id: "t", at: 1, kind: "tool", title: "Edit app.py", tool: "edit", status: "completed", text: "the whole output" },
    cutChat: { text: "go", images: [], attached: [] },
    copyChat: { id: "n", kind: "agent", space: "/demo", state: "idle", title: "New flow (copy)" },
    attach: { id: "f1", name: "brief.pdf", path: "/files/f1/brief.pdf" },
    issues: [{ number: 12, title: "Count is wrong", kind: "issue" }],
    editors: [{ id: "code", name: "VS Code" }],
    newTerminal: { id: "t", kind: "terminal", space: "/demo", state: "idle", title: "Terminal" },
    renameTerminal: { id: "t", kind: "terminal", space: "/demo", state: "idle", title: "Test" },
    chatAboutRun: { id: "n", kind: "agent", space: "/demo", state: "idle", title: "note" },
    reviewWorkflow: { effects: ["note.write · Shell"], digest: "d1", file: "/demo/.atelier/conduits/note/conduit.yaml" },
    workflows: [
      {
        name: "note", source: "project", description: "Write a note", main: "text", error: null, steps: [],
        inputs: [
          { name: "text", about: "What to say", default: null }, { name: "to_whom", about: "Who gets it", default: null },
          { name: "tone", about: "How it sounds", default: "plain" },
        ],
      },
      { name: "bad", source: "project", error: "tasks: not a list" },
    ],
  };
  return {
    reason: (error: unknown) => String(error),
    api: new Proxy({}, {
      get: (_, name: string) => (...args: unknown[]) => {
        calls.list.push([name, ...args]);
        if (name === "push") return Promise.reject(new Error("This repository has no remote to push to"));
        if (name === "changes" && args[0] === "/shop/web") return Promise.resolve({ repos: [], inside: "/shop", files: [] });
        return Promise.resolve(answers[name] ?? {});
      },
    }),
  };
});
const called = (name: string) => calls.list.filter((c) => c[0] === name);

beforeEach(() => {
  calls.list = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  useWork.setState({ link: "open", listed: true, sessions: [], chats: {}, gone: [] });
  useDrafts.setState({ drafts: {} });
  useStash.setState({ stashed: [] });
  usePrefs.setState({ picked: {} });
  useLayout.setState({ space: "/demo", desks: {} });
  useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [] }], files: {}, workflows: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a chat", () => {
  const detail: ChatDetail = {
    id: "c", kind: "agent", space: "/demo", state: "idle", title: "New flow", harness: "codex", level: "ask",
    options: [], commands: [{ name: "review", description: "Look at the changes" }], images: false, usage: null,
    queue: [], paused: false, connecting: false, note: null,
  };
  const open = (items: Item[], over: Partial<ChatDetail> = {}) => {
    const chat = { ...detail, ...over };
    useWork.setState({ sessions: [chat], chats: { c: { items, detail: chat } } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    return screen.getByLabelText<HTMLTextAreaElement>(/^Message to/);
  };
  const type = (box: HTMLTextAreaElement, text: string) =>
    fireEvent.change(box, { target: { value: text, selectionStart: text.length } });

  it("draws the end of a long flow first, and earlier messages when asked", () => {
    open(Array.from({ length: 80 }, (_, n): Item => ({ id: `u${n}`, at: n, kind: "user", text: `message ${n}`, files: [], images: [] })));
    const said = () => screen.getAllByText(/^message \d+$/).map((p) => p.textContent);
    expect([said().length, said()[0]]).toEqual([30, "message 50"]);
    fireEvent.click(screen.getByText("Show earlier messages"));
    fireEvent.click(screen.getByText("Show earlier messages"));
    expect(said()[0]).toBe("message 0");
    expect(screen.queryByText("Show earlier messages")).toBeNull();
    // What is drawn stays drawn when more is said.
    act(() => useWork.setState((s) => ({ chats: { c: { ...s.chats.c, items: [...s.chats.c.items, { id: "a", at: 99, kind: "assistant", text: "Done" }] } } })));
    expect(said()).toHaveLength(80);
  });

  it("keeps an agent's rarer options behind one button that names the ones in use", async () => {
    const choice = (value: string) => ({ value, name: value[0].toUpperCase() + value.slice(1), description: null });
    const options = [
      { id: "model", name: "Model", category: "model", current: "large", choices: [choice("large"), choice("small")] },
      { id: "fast", name: "Fast mode", category: "speed", current: "off", choices: [choice("off"), choice("on")] },
      { id: "agent", name: "Agent", category: null, current: "default", choices: [choice("default"), choice("reviewer"), choice("tester")] },
    ];
    open([], { options });
    expect(screen.getByTitle("Model").textContent).toBe("Large");
    expect(screen.queryByText("Off")).toBeNull();
    fireEvent.click(screen.getByLabelText("More options"));
    fireEvent.click(await screen.findByText("Fast mode"));
    expect(called("changeChat")).toContainEqual(["changeChat", "c", { option: "fast", value: "on" }]);
    // One with more choices shows them in the same place.
    fireEvent.click(screen.getByRole("button", { name: /^Agent\s*Default/ }));
    fireEvent.click(screen.getByText("Tester"));
    expect(called("changeChat")).toContainEqual(["changeChat", "c", { option: "agent", value: "tester" }]);
    act(() => useWork.setState((s) => ({ chats: { c: { ...s.chats.c, detail: { ...s.chats.c.detail, options: [
      options[0], { ...options[1], current: "on" }, { ...options[2], current: "tester" },
    ] } as ChatDetail } } })));
    expect(screen.getByTitle("More options").textContent).toBe("Fast mode, Tester");
  });

  it("reads a step's long output when it is opened", async () => {
    open([
      { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] },
      { id: "t", at: 1, kind: "tool", title: "Edit app.py", tool: "edit", status: "completed", held: true, added: 3, removed: 1 },
    ]);
    const step = screen.getByRole("button", { name: /Edit app\.py/ });
    expect(step.textContent).toContain("+3");
    expect(called("item")).toEqual([]);
    fireEvent.click(step);
    await waitFor(() => expect(screen.getByText("the whole output")).toBeTruthy());
    expect(called("item")).toEqual([["item", "c", "t"]]);
  });

  it("puts a chosen file in the message and sends it with Enter", async () => {
    const box = open([]);
    await waitFor(() => expect(useData.getState().files["/demo"]).toBeDefined());
    type(box, "Fix @app");
    screen.getByRole("option", { name: /app\.py/ });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("Fix @src/app.py ");
    expect(called("sendMessage")).toEqual([]);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(box.value).toBe(""));
    expect(called("sendMessage")).toEqual([
      ["sendMessage", "c", { id: expect.any(String), text: "Fix @src/app.py", images: [], files: ["src/app.py"] }, false],
    ]);
  });

  it("names another flow, and an issue", async () => {
    const other = { ...detail, id: "other-flow", title: "Fix the login page", line: "It works again", updatedAt: 5 };
    const box = open([]);
    act(() => useWork.setState((s) => ({ sessions: [...s.sessions, other, { ...other, id: "gone", title: "Old login", archived: true }] })));
    type(box, "Go on from @login");
    fireEvent.mouseDown(screen.getByRole("option", { name: /Fix the login page/ }));
    expect(box.value).toBe("Go on from @“Fix the login page” ");
    type(box, `${box.value}for #cou`);
    fireEvent.mouseDown(await screen.findByRole("option", { name: /Count is wrong/ }));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(called("sendMessage")).toEqual([
      ["sendMessage", "c", { id: expect.any(String), text: "Go on from @“Fix the login page” for #12", images: [], files: [], about: ["other-flow"] }, false],
    ]));
  });

  it("puts a file before a flow that fits no better", () => {
    const box = open([]);
    act(() => {
      useData.setState({ files: { "/demo": { files: ["docs/scale.md", "src/cart.py"], truncated: false } } });
      useWork.setState((s) => ({ sessions: [...s.sessions, { ...detail, id: "o", title: "Find the callers", line: "x" }, { ...detail, id: "p", title: "Cart", line: "x" }] }));
    });
    type(box, "Fix @ca");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      expect.stringMatching(/^cart.py/), expect.stringMatching(/^Cart/), expect.stringMatching(/^scale.md/), expect.stringMatching(/^Find the callers/)]);
  });

  it("starts in a new worktree only the flow that asks for it", async () => {
    open([]);
    fireEvent.click(screen.getByRole("button", { name: "This folder" }));
    fireEvent.click(screen.getByRole("button", { name: /^A new worktree/ }));
    screen.getByRole("button", { name: "New worktree" });
    cleanup();
    act(() => useDrafts.setState({ drafts: {} }));
    open([]);
    screen.getByRole("button", { name: "This folder" });
    act(() => usePrefs.setState({ apart: true }));
    screen.getByRole("button", { name: "New worktree" });
    act(() => usePrefs.setState({ apart: false }));
  });

  it("opens another new flow while the first one works, in the same pane", async () => {
    const box = open([]);
    act(() => useLayout.getState().show("/demo", { kind: "chat", ref: "c" }));
    type(box, "Fix it");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    await waitFor(() => expect(focusedPane("/demo")?.view).toEqual({ kind: "chat", ref: "n" }));
    expect(called("sendMessage")).toHaveLength(1);
    expect(useLayout.getState().desks["/demo"].tabs).toHaveLength(1);
  });

  it("goes to what waits for the person after a message sent the same way", async () => {
    const box = open([{ id: "u", at: 0, kind: "user", text: "go", files: [], images: [] }]);
    act(() => useWork.setState((s) => ({ sessions: [...s.sessions, { ...detail, id: "asks", title: "It asks", state: "blocked" }] })));
    type(box, "Next step");
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(focusedPane("/demo")?.view).toEqual({ kind: "chat", ref: "asks" }));
  });

  it("puts a message aside and brings it back", () => {
    const box = open([]);
    type(box, "A long thought");
    fireEvent.keyDown(box, { key: "s", ctrlKey: true });
    expect(box.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "1 put aside" }));
    fireEvent.click(screen.getByRole("button", { name: /^A long thought/ }));
    expect(box.value).toBe("A long thought");
    expect(useStash.getState().stashed).toEqual([]);
  });

  it("attaches a very long paste as a file, unless Shift is held", async () => {
    const box = open([]);
    const paste = () => fireEvent.paste(box, { clipboardData: { files: [], getData: () => "x".repeat(40_000) } });
    paste();
    await screen.findByText("brief.pdf");
    expect((called("attach")[0][1] as File).name).toBe("pasted text.txt");
    fireEvent.keyDown(box, { key: "V", ctrlKey: true, shiftKey: true });
    paste();
    expect(called("attach")).toHaveLength(1);
  });

  it("answers a permission question with a number key, once", async () => {
    open([
      { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] },
      { id: "q", at: 1, kind: "ask", call: "x", title: "rm -r build", toolKind: "execute", answer: null, options: [
        { id: "no", name: "No", kind: "reject_once" }, { id: "yes", name: "Yes", kind: "allow_once" },
      ] },
    ], { state: "blocked" });
    const card = screen.getByRole("group", { name: "The agent asks: rm -r build" });
    expect(card.textContent).toContain("Run this command?");
    expect(card.textContent).toContain("$ rm -r build");
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "1" });
    fireEvent.keyDown(card, { key: "2" });
    await waitFor(() => expect(called("answer")).toEqual([["answer", "c", "q", "yes"]]));
  });

  it("keeps what is being written when a waiting message comes back for editing", async () => {
    const box = open([{ id: "u", at: 0, kind: "user", text: "go", files: [], images: [] }],
      { state: "working", queue: [{ id: "q1", text: "Earlier words" }] });
    type(box, "New words");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(box.value).toBe("Earlier words\n\nNew words"));
  });

  it("keeps what is written while a message is on its way", async () => {
    const box = open([]);
    type(box, "First");
    fireEvent.keyDown(box, { key: "Enter" });
    type(box, "First and more");
    await waitFor(() => expect(box.value).toBe("and more"));
  });

  it("gives back the unsent message of a chat that is gone", async () => {
    useWork.setState({ sessions: [], chats: {} });
    useDrafts.setState({ drafts: { c: { text: "Half a thought", images: [] } } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    fireEvent.click(screen.getByRole("button", { name: "Put it in a new flow" }));
    await waitFor(() => expect(useDrafts.getState().drafts).toEqual({ n: { text: "Half a thought", images: [] } }));
  });

  it("shows an answer with a link that is not a valid address", () => {
    open([
      { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] },
      { id: "a", at: 1, kind: "assistant", text: "See [the report](docs/100%.md) first" },
    ]);
    screen.getByRole("button", { name: "the report" });
  });

  it("offers to undo a restore only while nothing came after it", async () => {
    const notice: Item = { id: "n", at: 1, kind: "notice", text: "Restored 1 file.", tone: "info", snapshot: "abc" };
    const user: Item = { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] };
    open([user, notice]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(called("rewind")).toEqual([["rewind", "c", "n"]]));
    cleanup();
    open([user, notice, { ...user, id: "u2" }]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("brings back sent messages with the arrow keys, and never over what is being written", () => {
    const user = (id: string, text: string): Item => ({ id, at: 0, kind: "user", text, files: [], images: [] });
    const box = open([user("1", "first"), user("2", "second")]);
    const press = (key: string) => fireEvent.keyDown(box, { key });
    press("ArrowUp");
    expect(box.value).toBe("second");
    press("ArrowUp");
    press("ArrowUp");
    expect(box.value).toBe("first");
    press("ArrowDown");
    press("ArrowDown");
    expect(box.value).toBe("");
    type(box, "new words");
    press("ArrowUp");
    expect(box.value).toBe("new words");
  });

  const spoken: Item[] = [
    { id: "u", at: 0, kind: "user", text: "first", files: [], images: [] },
    { id: "e", at: 0, kind: "turn_end", reason: "end_turn", files: [], seconds: 1, before: null, after: null },
    { id: "u2", at: 0, kind: "user", text: "second", files: [], images: [], snapshot: "s" },
  ];

  it("takes a message back to write it again, with or without the files", async () => {
    const box = open(spoken);
    fireEvent.click(screen.getAllByRole("button", { name: "Write this message again" })[1]);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Write here" }));
    await waitFor(() => expect(called("cutChat")).toEqual([["cutChat", "c", "u2", true]]));
    await waitFor(() => expect(box.value).toBe("second"));
  });

  it("writes a message again in a copy that ends before it", async () => {
    open(spoken);
    fireEvent.click(screen.getAllByRole("button", { name: "Write this message again" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Write in a copy" }));
    await waitFor(() => expect(called("copyChat")).toEqual([["copyChat", "c", "e"]]));
    await waitFor(() => expect(useDrafts.getState().drafts.n.text).toBe("second"));
    expect(called("cutChat")).toEqual([]);
  });

  it("does not take a message back while the agent works", () => {
    open(spoken, { state: "working" });
    for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name: "Write this message again" })) {
      expect(button.disabled).toBe(true);
    }
  });

  it("sends a file from the computer, and a picture as a file when the agent cannot see", async () => {
    const box = open([]);
    const files = [new File(["x"], "brief.pdf", { type: "application/pdf" }), new File(["x"], "shot.png", { type: "image/png" })];
    fireEvent.paste(box, { clipboardData: { files, getData: () => "" } });
    // Nothing is sent before the files are there.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    await waitFor(() => expect(called("attach").map(([, file]) => (file as File).name)).toEqual(["brief.pdf", "shot.png"]));
    await waitFor(() => expect(screen.getAllByText("brief.pdf")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(called("sendMessage")[0]).toMatchObject(["sendMessage", "c", {
      text: "", attached: [{ id: "f1", name: "brief.pdf" }, { id: "f1", name: "brief.pdf" }],
    }, false]));
    await waitFor(() => expect(useDrafts.getState().drafts).toEqual({}));
  });

  it("hands the chat to a workflow chosen with a slash", async () => {
    const box = open([]);
    await waitFor(() => expect(useData.getState().workflows["/demo"]).toBeDefined());
    type(box, "/no");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["/noteWorkflow. Write a note"]);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("");
    expect(called("changeChat")).toEqual([["changeChat", "c", { harness: "workflow:note" }]]);
  });

  it("lists only the workflows that fit what is typed", async () => {
    const box = open([]);
    await waitFor(() => expect(useData.getState().workflows["/demo"]).toBeDefined());
    const [note] = useData.getState().workflows["/demo"]!;
    useData.setState({ workflows: { "/demo": ["build", "note", "ship"].map((name) => ({ ...note!, name })) } });
    type(box, "/");
    expect(screen.getAllByRole("option")).toHaveLength(4);
    type(box, "/ship");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["/shipWorkflow. Write a note"]);
  });

  it("runs a workflow with the message and its other inputs, once all are there", async () => {
    const box = open([], { harness: "workflow:note" });
    const run = () => screen.getByRole<HTMLButtonElement>("button", { name: "Run note" });
    const to = await screen.findByLabelText<HTMLTextAreaElement>("to_whom");
    await screen.findByText("note.write · Shell");
    type(box, "Hello");
    expect(run().disabled).toBe(true);
    fireEvent.change(to, { target: { value: "Ann" } });
    expect(screen.getByLabelText<HTMLTextAreaElement>("tone").placeholder).toBe("plain");
    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    expect(screen.queryByLabelText("tone")).toBeNull();
    fireEvent.click(run());
    await waitFor(() => expect(called("sendMessage")).toEqual([
      ["sendMessage", "c", { id: expect.any(String), text: "Hello", inputs: { to_whom: "Ann" }, digest: "d1" }, false],
    ]));
    // The next run most likely goes to the same person.
    await waitFor(() => expect(box.value).toBe(""));
    expect(to.value).toBe("Ann");
  });

  it("lets an agent do what it planned, at the level that is chosen", async () => {
    const items: Item[] = [
      { id: "u", at: 0, kind: "user", text: "How?", files: [], images: [] },
      { id: "a", at: 1, kind: "assistant", text: "First this, then that." },
      { id: "e", at: 2, kind: "turn_end", reason: "end_turn", seconds: 3, before: null, after: null, files: [] },
    ];
    open(items, { level: "plan" });
    fireEvent.click(screen.getByRole("button", { name: "Edit files" }));
    await waitFor(() => expect(called("sendMessage")).toEqual([["sendMessage", "c", { text: "Go ahead with this plan." }]]));
    expect(called("changeChat")).toEqual([["changeChat", "c", { level: "edits" }]]);
    act(() => useWork.setState((s) => ({ chats: { c: { ...s.chats.c, detail: { ...detail, level: "edits" } } } })));
    expect(screen.queryByText("Go ahead with this plan?")).toBeNull();
  });

  it("offers a way on after a run that failed", async () => {
    open([
      { id: "u", at: 0, kind: "user", text: "Hello", files: [], images: [], to: "workflow:note" },
      { id: "r", at: 0, kind: "run", flow: "f", name: "note", status: "failed", text: "it broke" },
    ], { harness: "workflow:note", state: "failed" });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(called("continueRun")).toEqual([["continueRun", "c"]]));
    fireEvent.click(screen.getByRole("button", { name: "Fix with an agent" }));
    await waitFor(() => expect(called("changeChat")).toEqual([["changeChat", "c", { harness: "codex" }]]));
    expect(useDrafts.getState().drafts.c.text).toContain("fix it");
  });

  it("answers what a run asks from the chat", async () => {
    const asked: Item = {
      id: "q", at: 0, kind: "request", step: "s",
      request: { requestId: "q", flowId: "f", task: "approve", kind: "form", prompt: "Ship it?", fields: [{ name: "ok" }], askedAt: "", approval: true },
    };
    const run: RunDetail = {
      id: "run:f", kind: "run", space: "/demo", state: "blocked", flow: "f", title: "note", workflow: "note", status: "running",
      startedAt: 0, finishedAt: null, parent: null, inputs: {}, here: true,
    };
    const chat = { ...detail, harness: "workflow:note", state: "blocked" as const };
    useWork.setState({ sessions: [chat], chats: {
      c: { detail: chat, items: [
        { id: "u", at: 0, kind: "user", text: "Hello", files: [], images: [] },
        { id: "r", at: 0, kind: "run", flow: "f", name: "note", status: "running", text: "" },
      ] },
      "run:f": { detail: run, items: [asked] },
    } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
    const card = screen.getByRole("form", { name: "approve needs you" });
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "1" });
    await waitFor(() => expect(called("answerRun")).toEqual([["answerRun", "f", "q", { answers: { ok: "yes" } }]]));
  });
});

describe("subflows", () => {
  const flow = (id: string, over: Partial<ChatDetail> = {}): ChatDetail => ({
    id, kind: "agent", space: "/demo", state: "idle", title: `Flow ${id}`, harness: "codex", level: "ask", createdAt: 1,
    options: [], commands: [], images: false, usage: null, queue: [], paused: false, held: false, connecting: false, note: null, ...over,
  });
  const user: Item = { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] };
  const card: Item = { id: "f", at: 1, kind: "flow", flow: "b", title: "Read the tests", harness: "codex" };
  const show = (all: ChatDetail[], items: Record<string, Item[]>) => {
    useWork.setState({ sessions: all, chats: Object.fromEntries(all.filter((s) => items[s.id]).map((s) => [s.id, { items: items[s.id], detail: s }])) });
    render(<ChatPane id="a" space="/demo" pane="p" focused visible />);
  };
  const shown = () => useLayout.getState().desks["/demo"].tabs.map((t) => panes(t.root).map((p) => ("ref" in p.view ? p.view.ref : "")));

  it("show where they were started, with what they do now, and open beside", () => {
    useLayout.getState().show("/demo", { kind: "chat", ref: "a" });
    show([flow("a"), flow("b", { parent: "a", state: "working", title: "Tests", line: "Read pytest.ini" })], {
      a: [user, { id: "t", at: 1, kind: "tool", title: "Start a subflow", tool: "flow", name: "start_flow", status: "completed" }, card],
    });
    expect(screen.queryByText("Start a subflow")).toBeNull();
    const button = screen.getByTitle("Show this subflow beside");
    expect(button.textContent).toBe("TestscodexRead pytest.ini");
    fireEvent.click(button);
    expect(shown()).toEqual([["a", "b"]]);
    // It is open now, so it is not opened twice.
    fireEvent.click(button);
    expect(shown()).toEqual([["a", "b"]]);
  });

  it("are answered from the flow they belong to", async () => {
    show([flow("a"), flow("b", { parent: "a", state: "blocked", title: "Tests" })], {
      a: [user, card],
      b: [user, { id: "q", at: 1, kind: "ask", call: "x", title: "rm -r build", toolKind: "execute", answer: null, options: [
        { id: "yes", name: "Yes", kind: "allow_once" },
      ] }],
    });
    const ask = screen.getByRole("group", { name: "The agent asks: rm -r build" });
    expect(ask.textContent).toMatch(/^Tests/);
    fireEvent.click(screen.getByRole("button", { name: /Yes/ }));
    await waitFor(() => expect(called("answer")).toEqual([["answer", "b", "q", "yes"]]));
  });

  it("wait for the person before they run a workflow", async () => {
    show([flow("a", { state: "blocked", held: true, paused: true, harness: "workflow:deploy", queue: [{ id: "m", text: "to staging", inputs: { region: "eu" } }] })], { a: [user] });
    const ask = screen.getByRole("group", { name: "The agent wants to run a workflow" });
    expect(ask.textContent).toContain("Run the workflow deploy?");
    expect(ask.textContent).toContain("to stagingregion eu");
    expect(screen.queryByText("Waiting messages are on hold.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Do not run it" }));
    await waitFor(() => expect(called("unqueue")).toEqual([["unqueue", "a", "m"]]));
    expect(called("resumeQueue")).toEqual([]);
  });

  it("run a workflow as the person read it", async () => {
    show([flow("a", { state: "blocked", held: true, paused: true, harness: "workflow:deploy", queue: [{ id: "m", text: "go" }] })], { a: [user] });
    const run = screen.getByRole("button", { name: "Run it" }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    await screen.findByText("note.write · Shell");
    await waitFor(() => { fireEvent.click(run); expect(called("resumeQueue")).toEqual([["resumeQueue", "a", "d1"]]); });
  });

  it("report back without looking like the person", () => {
    show([flow("a")], { a: [user, { ...user, id: "r", text: "Subflow b is done.\n<answer>\nAll 12 pass.\n</answer>", flows: [{ id: "b", title: "Tests" }] }] });
    expect(screen.getAllByRole("button", { name: "Write this message again" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Tests reported back/ }));
    screen.getByText("All 12 pass.", { exact: false });
    expect(document.body.textContent).not.toContain("<answer>");
  });

  it("begin with a question beside the flow", async () => {
    show([flow("a", { state: "working" })], { a: [user] });
    const box = screen.getByLabelText<HTMLTextAreaElement>(/^Message to/);
    fireEvent.change(box, { target: { value: "/btw what is a worktree?", selectionStart: 5 } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(called("copyChat")).toEqual([["copyChat", "a", undefined, true]]));
    await waitFor(() => expect(called("sendMessage")[0]).toMatchObject(["sendMessage", "n", { text: "what is a worktree?" }]));
    await waitFor(() => expect(box.value).toBe(""));
  });

  it("give their answer to the flow they belong to", () => {
    show([flow("a", { parent: "top" }), flow("top", { title: "Main work" })], { a: [user,
      { id: "s", at: 1, kind: "assistant", text: "Use a lock.\nIt is enough." },
      { id: "e", at: 2, kind: "turn_end", reason: "end_turn", files: [], seconds: 1, before: null, after: null },
    ] });
    fireEvent.click(screen.getByRole("button", { name: "Put the answer in the flow this belongs to" }));
    expect(useDrafts.getState().drafts.top.text).toBe("> Use a lock.\n> It is enough.\n\n");
    expect(shown()).toEqual([["top"]]);
  });
});

describe("questions from the agent", () => {
  const field = (id: string, over: Partial<FormField>): FormField => ({
    id, text: null, label: null, type: "string", default: null, of: null, secret: false, required: false, options: [], ...over,
  });
  const options = (...names: string[]) => names.map((name) => ({ value: name.toLowerCase(), name, about: null, preview: null }));
  const ask = (fields: FormField[], answer: FormItem["answer"] = null) => {
    const chat: ChatDetail = {
      id: "c", kind: "agent", space: "/demo", state: "blocked", title: "x", harness: "claude-code", level: "ask", options: [], commands: [],
      images: false, usage: null, queue: [], paused: false, connecting: false, note: null,
    };
    useWork.setState({ sessions: [chat], chats: { c: { detail: chat, items: [
      { id: "u", at: 0, kind: "user", text: "go", files: [], images: [] }, { id: "f", at: 1, kind: "form", text: "", fields, answer },
    ] } } });
    render(<ChatPane id="c" space="/demo" pane="p" focused visible />);
  };

  it("take one key when there is one question with ready answers", async () => {
    ask([field("q", { type: "choice", text: "Which database?", options: options("Postgres", "SQLite") }), field("q_custom", { of: "q" })]);
    const form = screen.getByRole("form", { name: "Questions from the agent" });
    expect(document.activeElement).toBe(form);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.keyDown(form, { key: "2" });
    await waitFor(() => expect(called("fillForm")).toEqual([["fillForm", "c", "f", [["q", "sqlite"]]]]));
  });

  it("take the person's own words in place of a ready answer", async () => {
    ask([field("q", { type: "choice", required: true, text: "Which database?", options: options("Postgres", "SQLite") }), field("q_custom", { of: "q" })]);
    const own = screen.getByLabelText("Your own answer: Which database?");
    // A number typed there is text, not a choice.
    fireEvent.keyDown(own, { key: "2" });
    fireEvent.change(own, { target: { value: "2 of them" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(called("fillForm")).toEqual([["fillForm", "c", "f", [["q_custom", "2 of them"]]]]));
  });

  it("take a file as its path", async () => {
    ask([field("q", { type: "choice", text: "Which layout?", options: options("Wide", "Narrow") }), field("q_custom", { of: "q" })]);
    const own = screen.getByLabelText<HTMLInputElement>("Your own answer: Which layout?");
    fireEvent.change(own, { target: { value: "Like this:" } });
    fireEvent.paste(own, { clipboardData: { files: [new File(["x"], "layout.png")], getData: () => "" } });
    await waitFor(() => expect(own.value).toBe("Like this: /files/f1/brief.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(called("fillForm")).toHaveLength(1));
  });

  it("wait until every needed answer is there, and can be skipped", async () => {
    ask([
      field("a", { type: "choice", required: true, text: "Which one?", options: options("This", "That") }),
      field("b", { type: "choices", text: "What else?", options: options("Docs", "Tests", "Types") }),
    ]);
    const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Docs" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Types" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Docs" }));
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "That" }));
    fireEvent.click(send());
    await waitFor(() => expect(called("fillForm")).toEqual([["fillForm", "c", "f", [["b", ["types"]], ["a", "that"]]]]));
    cleanup();
    calls.list = [];
    ask([field("a", { text: "Which one?" })]);
    fireEvent.click(screen.getByRole("button", { name: "Skip the question" }));
    await waitFor(() => expect(called("fillForm")).toEqual([["fillForm", "c", "f", []]]));
  });

  it("stay in the flow with their answers", () => {
    ask([field("q", { type: "choice", text: "Which database?", options: options("Postgres") }), field("n", { of: "q" })], [["q", "postgres"], ["n", "version 17"]]);
    expect(screen.getByRole("definition").textContent).toBe("Postgres. version 17");
  });
});

describe("the changes", () => {
  it("commits and discards both names of a renamed file", async () => {
    render(<ChangesPanel space="/demo" />);
    const box = await screen.findByLabelText<HTMLTextAreaElement>("Commit message");
    fireEvent.change(box, { target: { value: "Rename it" } });
    // The message outlives the panel, as other unsent text does.
    cleanup();
    render(<ChangesPanel space="/demo" />);
    expect((await screen.findByLabelText<HTMLTextAreaElement>("Commit message")).value).toBe("Rename it");
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    await waitFor(() => expect(called("commit")).toEqual([["commit", "/demo", ".", "Rename it", ["old.py", "new.py"], false]]));
    await waitFor(() => expect(useDrafts.getState().drafts).toEqual({}));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes in new.py" }));
    await waitFor(() => expect(called("discard")).toEqual([["discard", "/demo", ".", ["old.py", "new.py"]]]));
  });

  it("opens the whole repository from a folder that is a part of it", async () => {
    render(<ChangesPanel space="/shop/web" />);
    fireEvent.click(await screen.findByRole("button", { name: "Open shop" }));
    await waitFor(() => expect(called("addSpace")).toEqual([["addSpace", "/shop", undefined]]));
  });
});

describe("branches and commits", () => {
  it("lets the agent write the commit message, once there is none", async () => {
    render(<ChangesPanel space="/demo" />);
    fireEvent.click(await screen.findByRole("button", { name: "Let the agent write the message" }));
    const box = screen.getByLabelText<HTMLTextAreaElement>("Commit message");
    await waitFor(() => expect(box.value).toBe("Rename the module"));
    expect(called("writeCommitMessage")).toEqual([["writeCommitMessage", "/demo", ".", ["old.py", "new.py"], "codex", []]]);
    expect(screen.queryByRole("button", { name: "Let the agent write the message" })).toBeNull();
    expect(called("commit")).toEqual([]);
  });

  it("puts a repository that is only here on GitHub, for nobody else to see", async () => {
    render(<ChangesPanel space="/demo" />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "team/shop " } });
    fireEvent.click(screen.getByRole("button", { name: "Publish, private" }));
    await waitFor(() => expect(called("publish")).toEqual([["publish", "/demo", ".", "team/shop", true]]));
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
  });

  it("moves to another branch, or to a new one", async () => {
    render(<ChangesPanel space="/demo" />);
    fireEvent.click(await screen.findByRole("button", { name: "Branch: main" }));
    fireEvent.click(await screen.findByRole("button", { name: /^theirs/ }));
    await waitFor(() => expect(called("switchBranch")).toEqual([["switchBranch", "/demo", ".", "theirs", false]]));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Branch: main" }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Branch: main" }));
    fireEvent.click(await screen.findByRole("button", { name: /^New branch/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "fix/login" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(called("switchBranch")[1]).toEqual(["switchBranch", "/demo", ".", "fix/login", true]));
  });

  it("opens the worktree that has the branch, since git allows no second one", async () => {
    useData.setState({ spaces: [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [{ path: "/trees/work", name: "work", branch: "work", managed: true }] }] });
    render(<ChangesPanel space="/demo" />);
    fireEvent.click(await screen.findByRole("button", { name: "Branch: main" }));
    fireEvent.click(await screen.findByRole("button", { name: /^work.*Opens its worktree/ }));
    expect(useLayout.getState().space).toBe("/trees/work");
    expect(called("switchBranch")).toEqual([]);
  });

  it("shows what an earlier commit changed", async () => {
    render(<ChangesPanel space="/demo" />);
    fireEvent.click(await screen.findByRole("tab", { name: "History" }));
    fireEvent.click(await screen.findByRole("button", { name: /Count to three.*Not pushed/ }));
    await waitFor(() => expect(panes(useLayout.getState().desks["/demo"].tabs[0].root)[0].view).toMatchObject({
      kind: "changes", ref: "commit:c0ffee1234", turn: { repo: ".", before: "p", after: "c0ffee1234", title: "Count to three" },
    }));
  });
});

describe("a folder's commands", () => {
  const test = { name: "Test", command: "npm test", setup: true };
  const spaces = [{ path: "/demo", name: "demo", branch: "main", git: true, home: false, worktrees: [], actions: [test] }];

  it("run in a terminal with their name, in place of the last run", async () => {
    const old = { id: "old", kind: "terminal" as const, space: "/demo", state: "idle" as const, title: "Test" };
    useData.setState({ spaces });
    useWork.setState({ sessions: [old, { ...old, id: "busy", state: "working" }] });
    render(<CommandMenu space="/demo" />);
    fireEvent.click(screen.getByRole("button", { name: "Run a command" }));
    fireEvent.click(await screen.findByRole("button", { name: /npm test/ }));
    await waitFor(() => expect(called("newTerminal")).toEqual([["newTerminal", "/demo", "npm test"]]));
    await waitFor(() => expect(called("closeTerminal")).toEqual([["closeTerminal", "old"]]));
    expect(called("renameTerminal")).toEqual([["renameTerminal", "t", "Test"]]);
  });

  it("are saved without the empty lines", async () => {
    useData.setState({ spaces: [{ ...spaces[0], actions: [] }] });
    render(<CommandMenu space="/demo" />);
    fireEvent.click(screen.getByRole("button", { name: "Run a command" }));
    fireEvent.click(await screen.findByRole("button", { name: /Add a command/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Lint " } });
    fireEvent.change(screen.getByLabelText("Command"), { target: { value: "ruff check" } });
    fireEvent.click(screen.getByRole("button", { name: "Another command" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(called("saveActions")).toEqual([
      ["saveActions", "/demo", [{ name: "Lint", command: "ruff check", setup: false }]],
    ]));
  });
});

describe("a workflow run", () => {
  const flowId = "20261221_ab12cd34_note";
  const detail: RunDetail = {
    id: `run:${flowId}`, kind: "run", space: "/demo", state: "working", flow: flowId, title: "note", workflow: "note",
    status: "running", startedAt: 1, finishedAt: null, parent: null, inputs: { text: "Hello", to_whom: "Ann" }, here: true,
  };
  const step = (name: string, over: Partial<StepItem>): StepItem => ({
    id: name, at: 1, kind: "step", name, tool: "tool:bash", about: "", round: 1, of: 1, state: "completed", flow: flowId,
    seconds: 2, prompt: null, reason: null, ...over,
  });
  const show = (over: Partial<RunDetail>, items: Item[] = []) => {
    useWork.setState({ chats: { [detail.id]: { items, detail: { ...detail, ...over } } } });
    render(<MemoryRouter><RunPane flowId={flowId} space="/demo" focused visible /></MemoryRouter>);
  };
  const buttons = () => screen.getAllByRole("button").map((b) => b.textContent?.trim()).filter((n) => /Stop|Fix|Ask|Continue|Run again/.test(n!));

  it("can be stopped while it runs here, and only here", async () => {
    show({});
    expect(buttons()).toEqual(["Stop"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(called("stopRun")).toEqual([["stopRun", flowId]]));
    cleanup();
    show({ here: false });
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("is not a failure to fix when a person stopped it", () => {
    show({ status: "stopped" });
    expect(buttons()).toEqual(["Ask an agent about it", "Run again"]);
  });

  it("goes on after a failure without leaving the page", async () => {
    show({ status: "failed" });
    expect(buttons()).toEqual(["Fix with an agent", "Continue", "Run again"]);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(called("resumeRun")).toEqual([["resumeRun", flowId]]));
  });

  it("runs again as a chat with the same inputs", async () => {
    useData.setState({ workflows: {} });
    show({ status: "completed" });
    // Which input the message fills in is read first.
    await waitFor(() => expect(useData.getState().workflows["/demo"]).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(called("chatAboutRun")[0]).toMatchObject(["chatAboutRun", flowId, { harness: "workflow:note" }]));
    await waitFor(() => expect(useDrafts.getState().drafts.n).toEqual({ text: "Hello", images: [], inputs: { to_whom: "Ann" } }));
    expect(panes(useLayout.getState().desks["/demo"].tabs[0].root)[0].view).toEqual({ kind: "chat", ref: "n" });
  });

  it("opens the step that works or failed, and shows the result last", () => {
    const ran = (id: string, at: string, text: string): Item => ({ id, at: 1, kind: "tool", step: at, title: at, tool: "execute", status: "completed", text });
    show({ status: "failed" }, [
      step("build", {}), ran("b", "build", "built it"),
      step("check", { state: "failed" }), ran("c", "check", "3 tests failed"),
      step("ship", { at: 0, state: "cancelled", seconds: null }),
    ]);
    const rows = screen.getAllByRole("listitem").map((row) => row.querySelector("button")!);
    expect(rows.map((row) => row.getAttribute("aria-expanded"))).toEqual(["false", "true", null]);
    expect(rows[0].textContent).toContain("built it");
    screen.getByText("3 tests failed");
    fireEvent.click(rows[0]);
    expect(rows[0].getAttribute("aria-expanded")).toBe("true");
  });

  it("says so when its record is gone", () => {
    useWork.setState({ gone: [detail.id] });
    render(<RunPane flowId={flowId} space="/demo" focused visible />);
    screen.getByText("This run cannot be read. Its record is gone or damaged.");
  });
});

describe("the workflows", () => {
  it("open as a chat, and a broken one says why it cannot", async () => {
    render(<MemoryRouter><WorkflowPane space="/demo" pane="p" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /^note/ }));
    await waitFor(() => expect(called("newChat")[0]).toMatchObject(["newChat", { space: "/demo", harness: "workflow:note" }]));
    screen.getByText("tasks: not a list");
    fireEvent.click(screen.getByRole("button", { name: /Open the file/ }));
    const { desks } = useLayout.getState();
    expect(JSON.stringify(desks["/demo"])).toMatch(/\.atelier\/conduits\/[a-z]+\/conduit\.yaml/);
  });
});
