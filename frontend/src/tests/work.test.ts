import { beforeEach, describe, expect, it } from "vitest";
import { address } from "@/features/work/BrowserPane";
import { mentionAt } from "@/features/work/Composer";
import { parseDiff } from "@/features/work/diff";
import { pairs } from "@/features/work/DiffView";
import { rows } from "@/features/work/FilesPanel";
import { best } from "@/features/work/fuzzy";
import {
  closePane, closeView, EMPTY, moveTab, noted, openTab, panes, setRatio, show, split, stepPane, toggleZoom, type Desk, type Split,
} from "@/features/work/layout";
import { family, worst, worthALine } from "@/features/work/Sidebar";
import { apply } from "@/features/work/store";
import { gist } from "@/features/work/RunThread";
import { blocks, nest, summarise } from "@/features/work/Steps";
import type { ChatDetail, Item, Session, StepItem, ToolItem } from "@/features/work/types";

const session = (id: string, over: Partial<Session> = {}): Session =>
  ({ id, kind: "agent", space: "/a", state: "idle", title: id, ...over });
const tool = (id: string, kind: string, over: Partial<ToolItem> = {}): ToolItem =>
  ({ id, at: 0, kind: "tool", title: id, tool: kind, status: "completed", ...over });

describe("what the server says", () => {
  const start = { link: "open" as const, refusal: "", listed: true, sessions: [session("a"), session("b")], chats: {}, gone: [], plans: [], computers: [] };

  it("changes one session and leaves the others as they are", () => {
    const next = apply(start, { type: "session", session: session("b", { state: "working" }) });
    expect(next.sessions.map((s) => s.state)).toEqual(["idle", "working"]);
    expect(next.sessions[0]).toBe(start.sessions[0]);
    const left = apply(next, { type: "gone", session: "a" });
    expect([left.sessions.map((s) => s.id), left.gone]).toEqual([["b"], ["a"]]);
  });

  it("adds text to the item that is being written", () => {
    const detail = {} as ChatDetail;
    const items: Item[] = [
      { id: "u", at: 0, kind: "user", text: "hi", files: [], images: [] },
      { id: "t", at: 1, kind: "assistant", text: "Hel" },
    ];
    let state = apply(start, { type: "items", session: "a", items, detail });
    state = apply(state, { type: "append", session: "a", item: "t", text: "lo" });
    expect(state.chats.a.items[1]).toMatchObject({ text: "Hello" });
    expect(state.chats.a.items[0]).toBe(items[0]);
    state = apply(state, { type: "item", session: "a", item: tool("x", "read") });
    state = apply(state, { type: "item", session: "a", item: tool("x", "read", { status: "failed" }) });
    expect(state.chats.a.items.map((i) => i.id)).toEqual(["u", "t", "x"]);
    expect(state.chats.a.items[2]).toMatchObject({ status: "failed" });
  });

  it("puts the earlier part of a long flow before the rest, once", () => {
    const say = (id: string): Item => ({ id, at: 0, kind: "assistant", text: id });
    let state = apply(start, { type: "items", session: "a", items: [say("c")], detail: {} as ChatDetail, earlier: 2, before: "b" });
    const part = { type: "earlier" as const, session: "a", to: "c", items: [say("b")], earlier: 1, before: "a" };
    state = apply(apply(state, part), part);
    expect(state.chats.a).toMatchObject({ earlier: 1, before: "a" });
    expect(state.chats.a.items.map((i) => i.id)).toEqual(["b", "c"]);
  });

  it("drops news of a chat no pane shows", () => {
    expect(apply(start, { type: "append", session: "a", item: "t", text: "x" })).toBe(start);
  });
});

describe("tabs and panes", () => {
  const chat = (ref: string) => ({ kind: "chat" as const, ref });
  const refs = (desk: Desk) => desk.tabs.map((t) => panes(t.root).map((p) => ("ref" in p.view ? p.view.ref : p.view.kind)));
  let desk: Desk;
  beforeEach(() => { desk = openTab(openTab(EMPTY, chat("a")), chat("b")); });

  it("goes to a view that is open instead of opening it twice", () => {
    const back = show(desk, chat("a"));
    expect(refs(back)).toEqual([["a"], ["b"]]);
    expect(back.active).toBe(desk.tabs[0].id);
    expect(refs(show(back, chat("c")))).toEqual([["a"], ["c"], ["b"]]);
  });

  it("splits, moves between and closes panes", () => {
    const first = panes(desk.tabs[1].root)[0].id;
    let next = split(desk, first, "row", chat("c"));
    next = split(next, next.tabs[1].focus, "column", chat("d"));
    expect(refs(next)).toEqual([["a"], ["b", "c", "d"]]);
    expect(stepPane(next, 1).tabs[1].focus).toBe(first);
    const zoomed = toggleZoom(next);
    expect(zoomed.tabs[1].zoom).toBe(next.tabs[1].focus);
    next = closePane(zoomed, next.tabs[1].focus);
    expect(refs(next)).toEqual([["a"], ["b", "c"]]);
    expect(next.tabs[1]).toMatchObject({ focus: first, zoom: undefined });
    next = closeView(next, (view) => view.kind === "chat" && view.ref !== "a");
    expect(refs(next)).toEqual([["a"]]);
    expect(next.active).toBe(desk.tabs[0].id);
    expect(closePane(next, panes(next.tabs[0].root)[0].id)).toEqual(EMPTY);
  });

  it("remembers the chat that was looked at last, for what is said about its changes", () => {
    let next = noted(show(desk, chat("a")));
    expect(next.chat).toBe("a");
    next = noted(openTab(next, { kind: "changes", ref: "" }));
    expect(next.chat).toBe("a");
    // Two beside each other: the one in focus last.
    next = noted(split(noted(show(next, chat("b"))), panes(next.tabs.at(-1)!.root)[0].id, "row", { kind: "changes", ref: "x" }));
    expect(next.chat).toBe("b");
  });

  it("puts away the flows that nobody looked at for long, and never a file or a terminal", () => {
    let many = noted(openTab(openTab(EMPTY, { kind: "file", ref: "a.py" }), { kind: "terminal", ref: "t" }));
    for (let n = 0; n < 12; n += 1) {
      many = noted(openTab(many, chat(`c${n}`)));
      if (n > 5) many = noted(show(many, chat("c1")));  // This one is looked at again and again.
    }
    const open = refs(many).flat();
    expect(open).toHaveLength(12);
    expect(open).toEqual(expect.arrayContaining(["a.py", "t", "c1", "c11"]));
    expect(open).not.toContain("c0");
  });

  it("keeps a usable size for each side and reorders tabs", () => {
    const halves = split(desk, desk.tabs[1].focus, "row", chat("c"));
    const root = halves.tabs[1].root as Split;
    expect((setRatio(halves, root.id, 0.99).tabs[1].root as Split).ratio).toBe(0.85);
    expect(refs(moveTab(desk, desk.tabs[1].id, desk.tabs[0].id))).toEqual([["b"], ["a"]]);
  });
});

describe("diffs", () => {
  const patch = [
    "diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,4 +1,4 @@ def f():", " one", "-two", "-- three", "+2", " four",
    "\\ No newline at end of file", "@@ -9 +8,2 @@", " nine", "+ten", "",
  ].join("\n");

  it("numbers both sides, even for lines that look like headers", () => {
    const { hunks, notes } = parseDiff(patch);
    expect(notes).toEqual([]);
    expect(hunks[0].heading).toBe("def f():");
    expect(hunks[0].lines.map((l) => [l.kind, l.text, l.old, l.new])).toEqual([
      ["same", "one", 1, 1], ["del", "two", 2, null], ["del", "- three", 3, null], ["add", "2", null, 2], ["same", "four", 4, 3],
    ]);
    expect(hunks[1].lines.map((l) => [l.old, l.new])).toEqual([[9, 8], [null, 9]]);
  });

  it("puts the old text beside the new", () => {
    const sides = pairs(parseDiff(patch).hunks[0].lines).map(([a, b]) => [a?.text, b?.text]);
    expect(sides).toEqual([["one", "one"], ["two", "2"], ["- three", undefined], ["four", "four"]]);
  });

  it("says what git says when there are no lines", () => {
    expect(parseDiff("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n"))
      .toEqual({ hunks: [], notes: ["This is not a text file."] });
  });
});

describe("the transcript", () => {
  const items: Item[] = [
    { id: "u", at: 0, kind: "user", text: "hi", files: [], images: [] },
    { id: "th", at: 0, kind: "thought", text: "hm" },
    tool("r", "read"), tool("e1", "edit", { paths: [{ path: "a", line: 1 }] }),
    tool("e2", "edit", { paths: [{ path: "a", line: 9 }] }), tool("x", "execute"),
    { id: "q", at: 0, kind: "ask", call: "x", title: "rm", toolKind: "execute", options: [], answer: null },
    { id: "a", at: 0, kind: "assistant", text: "done" },
    tool("s", "search"),
  ];

  it("groups steps between texts, and leaves an open question out", () => {
    expect(blocks(items).map((b) => (b.kind === "steps" ? b.steps.map((s) => s.id) : b.id)))
      .toEqual(["u", ["th", "r", "e1", "e2", "x"], "a", ["s"]]);
  });

  it("counts a file edited twice once", () => {
    const [, group] = blocks(items);
    expect(group.kind === "steps" && summarise(group.steps)).toBe("Edited 1 file, ran 1 command, read 1 file");
    expect(summarise([items[1] as never])).toBe("Thought about it");
  });
});

describe("a run's steps", () => {
  const step = (tool: string, over: Partial<StepItem> = {}): StepItem => ({
    id: "s", at: 0, kind: "step", name: "s", tool, about: "Check it", round: 1, of: 1, state: "completed", flow: "f",
    seconds: 1, prompt: null, reason: null, ...over,
  });

  it("says in one line what each did", () => {
    const said: Item = { id: "a", at: 0, kind: "assistant", text: "\n## All **good**\nMore" };
    expect(gist(step("harness:codex"), [tool("r", "read"), said])).toBe("All good");
    expect(gist(step("tool:bash"), [tool("x", "execute", { text: "one\ntwo\n" })])).toBe("two");
    expect(gist(step("tool:hitl"), [{ id: "g", at: 0, kind: "gate", prompt: "Ship?", answer: "yes", allowed: true }])).toBe("yes");
    expect(gist(step("tool:bash", { state: "skipped", reason: "no match" }), [])).toBe("no match");
    expect(gist(step("tool:bash", { state: "pending" }), [])).toBe("Check it");
  });
});

describe("finding things", () => {
  it("puts a match in the file name first", () => {
    const files = ["src/app/index.ts", "src/routes/work.py", "tests/test_work.py", "docs/network.md"];
    expect(best(files, "work", (f) => f, 9)).toEqual(["src/routes/work.py", "docs/network.md", "tests/test_work.py"]);
    expect(best(files, "sai", (f) => f, 9)).toEqual(["src/app/index.ts"]);
    expect(best(files, "zz", (f) => f, 9)).toEqual([]);
  });

  it("knows when the word at the caret asks for a file or a command", () => {
    expect(mentionAt("look at @src/ap", 15)).toEqual({ kind: "file", query: "src/ap", from: 8 });
    expect(mentionAt("fix #12", 7)).toEqual({ kind: "issue", query: "12", from: 4 });
    expect(mentionAt("/rev", 4)).toEqual({ kind: "command", query: "rev", from: 0 });
    expect(mentionAt("mail me@home", 12)).toBeNull();
    expect(mentionAt("a /rev", 6)).toBeNull();
  });

  it("shows folders first and joins those that hold only one folder", () => {
    const files = ["b.txt", "src/main/java/App.java", "a/x.txt"];
    expect(rows(files, new Set()).map((r) => r.path)).toEqual(["a", "src/main/java", "b.txt"]);
    expect(rows(files, new Set(["src/main/java"])).find((r) => r.name === "App.java"))
      .toEqual({ path: "src/main/java/App.java", name: "App.java", depth: 1, folder: false });
  });

  it("reads a port or an address as a local site", () => {
    expect(["3000", "3000/a", "localhost:5173", "https://x.test/"].map(address))
      .toEqual(["http://localhost:3000", "http://localhost:3000/a", "http://localhost:5173", "https://x.test/"]);
  });
});

describe("the sidebar", () => {
  it("lets the state that needs a person win", () => {
    expect(worst(["idle", "working", "blocked", "failed"])).toBe("blocked");
    expect(worst(["idle", "ended"])).toBeUndefined();
  });

  it("keeps chats, unread runs and the last three runs in the list", () => {
    const run = (id: string, state: Session["state"], createdAt: number) => session(id, { kind: "run", state, createdAt });
    const all = [session("chat"), run("on", "working", 0), run("bad", "failed", 1), ...[2, 3, 4, 5, 6].map((at) => run(`${at}`, "idle", at))];
    const { shown, rest } = worthALine(all);
    expect(shown.map((s) => s.id)).toEqual(["chat", "on", "bad", "4", "5", "6"]);
    expect(rest).toBe(2);
  });
});

describe("subflows", () => {
  it("stand under their flow in the order they were started, wherever they work", () => {
    const all = [
      session("b2", { parent: "b", createdAt: 5, space: "/tree" }), session("a", { createdAt: 1 }), session("b1", { parent: "b", createdAt: 3 }),
      session("b", { createdAt: 2 }), session("lost", { parent: "gone", createdAt: 0 }), session("deep", { parent: "b1", createdAt: 4 }),
    ];
    const { tops, under } = family(all);
    expect(tops.map((s) => s.id)).toEqual(["b", "a", "lost"]);
    expect([...under].map(([id, flows]) => [id, flows.map((s) => s.id)])).toEqual([["b", ["b1", "b2"]], ["b1", ["deep"]]]);
  });

  it("of the agent's own kind show inside the step that started them", () => {
    const items: Item[] = [
      tool("task", "think"), tool("read", "read", { within: "task" }), tool("own", "execute"),
      { id: "said", at: 0, kind: "assistant", text: "found it", within: "task" }, tool("deep", "read", { within: "read" }),
    ];
    const [task, own] = nest(items) as ToolItem[];
    expect([task.id, own.id]).toEqual(["task", "own"]);
    expect(task.inside!.map((i) => i.id)).toEqual(["read", "said"]);
    expect((task.inside![0] as ToolItem).inside!.map((i) => i.id)).toEqual(["deep"]);
    expect(blocks(items)).toHaveLength(1);
    // Nothing to nest costs nothing.
    expect(nest([tool("x", "read")])).toHaveLength(1);
  });
});
