import { memo, useEffect, useState, type ReactNode } from "react";
import {
  ArrowRightLeft, Brain, ChevronRight, FileText, Globe, PencilLine, Search, ShieldCheck, ShieldX,
  SquareTerminal, Trash2, Waypoints, Wrench,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { api } from "./api";
import { DiffView } from "./DiffView";
import type { Mark } from "./Line";
import { parseDiff } from "./diff";
import { Markdown } from "./Markdown";
import { Picture } from "./Shown";
import { whole } from "./store";
import type { AskItem, Item, PlanItem, TextItem, ToolItem, TurnEndItem } from "./types";
import { Counts } from "./ui";

type Step = ToolItem | TextItem | AskItem;
export type Block =
  | { kind: "steps"; id: string; steps: Step[] }
  | { kind: "item"; id: string; item: Exclude<Item, ToolItem | AskItem> };

/** Put what an agent's own subagents did inside the step that started each. */
export function nest(items: Item[]): Item[] {
  const inside = new Map<string, Item[]>();
  for (const item of items) {
    if (item.within) inside.set(item.within, [...(inside.get(item.within) ?? []), item]);
  }
  if (!inside.size) return items;
  const known = new Set(items.map((item) => item.id));
  const fill = (item: Item): Item =>
    item.kind === "tool" && inside.has(item.id) ? { ...item, inside: inside.get(item.id)!.map(fill) } : item;
  return items.filter((item) => !item.within || !known.has(item.within)).map(fill);
}

/** Put the agent's steps between two texts into one block. Open questions are left out: they have their own place. */
export function blocks(items: Item[]): Block[] {
  const result: Block[] = [];
  for (const item of nest(items)) {
    if ((item.kind === "ask" || item.kind === "form") && item.answer === null) continue;
    // The subflow itself, what the agent shows or the workflow it saved is there.
    if (item.kind === "tool" && ["start_flow", "show", "save_workflow"].includes(item.name ?? "") && item.status !== "failed") continue;
    if (item.kind === "tool" || item.kind === "thought" || item.kind === "ask") {
      const last = result[result.length - 1];
      if (last?.kind === "steps") last.steps.push(item as Step);
      else result.push({ kind: "steps", id: item.id, steps: [item as Step] });
    } else {
      result.push({ kind: "item", id: item.id, item });
    }
  }
  return result;
}

/** What an agent did and said on the way to its answer, as one line until someone opens it. */
export interface Way { kind: "way"; id: string; opened: boolean; steps: Step[]; blocks: Block[] }

/** Fold the way to each answer. The turns in `kept` stay as they are, such as one that was followed here. */
export function foldWays(all: Block[], opened: Set<string>, kept: (end: string) => boolean): (Block | Way)[] {
  const drawn: (Block | Way)[] = [];
  let turn: Block[] = [];
  const close = (end?: TurnEndItem) => {
    const said = (block: Block) => block.kind === "item" && block.item.kind === "assistant";
    const last = turn.map((block) => block.kind).lastIndexOf("steps");
    // What an agent did after its last words was not on the way to them. It may have failed.
    const answer = turn.some((block, index) => index > last && said(block)) ? last + 1 : turn.map(said).lastIndexOf(true);
    const way = turn.filter((block, index) => index < answer && (block.kind === "steps" || block.item.kind === "plan" || said(block)));
    if (end?.reason !== "end_turn" || way.length < 3 || kept(end.id)) drawn.push(...turn);
    else {
      const id = `way ${end.id}`;
      const inside = new Set(way);
      for (const block of turn) {
        if (block === way[0]) drawn.push({ kind: "way", id, opened: opened.has(id), blocks: way, steps: way.flatMap((one) => (one.kind === "steps" ? one.steps : [])) });
        if (!inside.has(block) || opened.has(id)) drawn.push(block);
      }
    }
    turn = [];
  };
  for (const block of all) {
    const item = block.kind === "item" ? block.item : undefined;
    if (item?.kind !== "user" && item?.kind !== "turn_end") turn.push(block);
    else {
      close(item.kind === "turn_end" ? item : undefined);
      drawn.push(block);
    }
  }
  close();
  return drawn;
}

/** What stands beside a group of steps that is over. */
export function markOf(steps: Step[]): Mark {
  const last = steps.filter((step): step is ToolItem => step.kind === "tool").pop();
  return last && (last.status === "failed" || !!last.exitCode) ? "dot" : "done";
}

/** The line that stands for the way to an answer. */
export const WayRow = memo(function WayRow({ way, onToggle }: { way: Way; onToggle: () => void }) {
  const { steps } = way;
  return (
    <div className="-mx-1.5 my-1">
      <button type="button" aria-expanded={way.opened} onClick={onToggle}
        className={summary}>
        <span className="truncate">{summarise(steps)}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", way.opened && "rotate-90")} />
      </button>
      {!way.opened && <Pictures of={steps.filter((step): step is ToolItem => step.kind === "tool")} />}
    </div>
  );
  // It is over, so only the person and earlier messages that come in change it.
}, (before, now) => before.way.opened === now.way.opened && before.way.steps.length === now.way.steps.length);

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Say in one line what a group of steps did. */
export function summarise(steps: Step[]): string {
  const tools = steps.filter((step): step is ToolItem => step.kind === "tool");
  const count = (...kinds: string[]) => tools.filter((tool) => kinds.includes(tool.tool)).length;
  const edited = new Set(
    tools.filter((t) => ["edit", "delete", "move"].includes(t.tool))
      .flatMap((t) => (t.paths?.length ? t.paths.map((p) => p.path) : [t.title])),
  ).size;
  const ran = count("execute");
  const read = count("read");
  const looked = count("search", "fetch");
  const other = tools.length - ran - read - looked - count("edit", "delete", "move");
  const said = [
    edited && `edited ${plural(edited, "file")}`,
    ran && `ran ${plural(ran, "command")}`,
    read && `read ${plural(read, "file")}`,
    looked && `searched ${looked === 1 ? "once" : `${looked} times`}`,
    other && `took ${plural(other, "other step")}`,
  ].filter(Boolean).join(", ");
  return said ? said[0].toUpperCase() + said.slice(1) : "Thought about it";
}

const ICONS: Record<string, typeof Wrench> = {
  read: FileText, edit: PencilLine, delete: Trash2, move: ArrowRightLeft, search: Search,
  execute: SquareTerminal, think: Brain, fetch: Globe, flow: Waypoints,
};

export function Fold({ icon, title, end, children, start = false, tone }: {
  icon: ReactNode;
  title: ReactNode;
  end?: ReactNode;
  children?: ReactNode;
  start?: boolean;
  tone?: string;
}) {
  const [opened, setOpened] = useState(start);
  const row = "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-sm px-1.5 text-left text-body text-muted-foreground [&>svg]:size-3.5 [&>svg]:shrink-0";
  if (!children) return <div className={cn(row, tone)}>{icon}<span className="min-w-0 flex-1 truncate">{title}</span>{end}</div>;
  return (
    <div>
      <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}
        className={cn(row, "hover:bg-muted hover:text-foreground pointer-coarse:min-h-10", tone)}>
        {icon}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {end}
        <ChevronRight className={cn("transition-transform", opened && "rotate-90")} />
      </button>
      {opened && <div className="my-1 ml-2 border-l border-border pl-3">{children}</div>}
    </div>
  );
}

export const Output = ({ children }: { children: string }) => (
  <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/60 px-3 py-2.5 font-mono text-label">{children}</pre>
);

/** What a step did, in full. */
export function StepBody({ step }: { step: Pick<ToolItem, "patch" | "command" | "text" | "paths" | "pictures" | "title"> }) {
  return (
    <div className="flex flex-col gap-1.5">
      {step.command && <Output>{`$ ${step.command}`}</Output>}
      {step.patch && (
        <div className="max-h-[28rem] overflow-auto rounded-md border border-border bg-card">
          <DiffView patch={step.patch} path={step.paths?.[0]?.path ?? step.title} />
        </div>
      )}
      {step.text && <Output>{step.text}</Output>}
      <Pictures of={[step]} />
    </div>
  );
}

/** The pictures that steps came with, such as screenshots. */
function Pictures({ of }: { of: Pick<ToolItem, "pictures" | "title">[] }) {
  // An agent often takes the same one again.
  const all = new Map(of.flatMap((step) => (step.pictures ?? []).map((picture) => [picture.id, { picture, title: step.title }] as const)));
  if (!all.size) return null;
  return (
    <div className="flex flex-wrap gap-2 px-1.5 py-1">
      {[...all.values()].map(({ picture, title }) => <Picture key={picture.id} src={api.kept(picture)} alt={title ?? "Picture"} className="max-h-40" />)}
    </div>
  );
}

/** Asks for the output of a step that came without it. The step shows it once it is here. */
function Held({ step, session }: { step: ToolItem; session: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { whole(session, step).catch(() => setFailed(true)); }, [session, step]);
  return <p role="status" className="min-h-7 text-body text-muted-foreground">{failed ? "This could not be read. Close it and open it again." : "Loading…"}</p>;
}

const StepRow = memo(function StepRow({ step, session }: { step: Step; session?: string }) {
  if (step.kind === "thought") {
    const line = step.text.trim().split("\n")[0].replace(/\*\*/g, "");
    return (
      <Fold icon={<Brain />} title={line || "Thinking"}>
        <div className="text-muted-foreground"><Markdown text={step.text} /></div>
      </Fold>
    );
  }
  if (step.kind === "ask") {
    return (
      <Fold
        icon={step.allowed ? <ShieldCheck className="text-ok" /> : <ShieldX className="text-destructive" />}
        title={`${step.answer}: ${step.title}`}
      />
    );
  }
  const tool = step as ToolItem;
  const Icon = ICONS[tool.tool] ?? Wrench;
  const failed = tool.status === "failed" || !!tool.exitCode;
  const lines = tool.patch ? parseDiff(tool.patch).hunks.flatMap((hunk) => hunk.lines) : [];
  const added = tool.added ?? lines.filter((l) => l.kind === "add").length;
  const removed = tool.removed ?? lines.filter((l) => l.kind === "del").length;
  const running = tool.status === "pending" || tool.status === "in_progress";
  const now = running && tool.inside?.filter((item): item is ToolItem => item.kind === "tool").pop();
  return (
    <Fold
      icon={<Icon className={cn(
        failed && "text-destructive",
        running && "animate-pulse text-flow",
      )} />}
      title={<span className={tool.command ? "font-mono text-label" : undefined}>{tool.command ?? tool.title}{now && ` · ${now.title}`}</span>}
      end={
        <>
          {added + removed > 0 && <Counts added={added} removed={removed} />}
          {!!tool.inside && !now && <span className="shrink-0 text-label">{plural(tool.inside.filter((item) => item.kind === "tool").length, "step")}</span>}
          {failed && <span className="shrink-0 text-label text-destructive">{tool.exitCode ? `exit ${tool.exitCode}` : "failed"}</span>}
        </>
      }
    >
      {(tool.patch || tool.text || tool.command || tool.inside || tool.held || tool.pictures) && (
        <>
          {tool.inside && <Subagent items={tool.inside} live={running} session={session} />}
          {tool.held && session ? <Held step={tool} session={session} /> : <StepBody step={tool} />}
        </>
      )}
    </Fold>
  );
});

/** What an agent's own subagent did and said. */
function Subagent({ items, live, session }: { items: Item[]; live: boolean; session?: string }) {
  const all = blocks(items);
  return all.map((block, index) => (block.kind === "steps"
    ? <Steps key={block.id} steps={block.steps} session={session} live={live && index === all.length - 1} />
    : "text" in block.item && block.item.text && <div key={block.id} className="my-1 px-1.5 text-body text-muted-foreground"><Markdown text={block.item.text} /></div>));
}

const LIVE_STEPS = 4;
/** One line for many steps. Its words begin where those of an answer do. */
const summary = "flex min-h-7 max-w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-body text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:min-h-10";

export const Steps = memo(function Steps({ steps, live, session }: {
  steps: Step[]; live: boolean;
  /** The chat to ask for long output that was left out. */
  session?: string;
}) {
  const [opened, setOpened] = useState(false);
  // A finished group is one line. A running one shows its last steps as they happen.
  const folded = live ? steps.slice(0, -LIVE_STEPS) : steps.length > 2 ? steps : [];
  const shown = opened ? steps : steps.slice(folded.length);
  return (
    <div className="-mx-1.5 my-1">
      {folded.length > 0 && (
        <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)} className={summary}>
          <span className="truncate">{summarise(opened ? steps : folded)}</span>
          <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", opened && "rotate-90")} />
        </button>
      )}
      <div className={cn(folded.length > 0 && opened && "ml-1.5")}>
        {shown.map((step) => <StepRow key={step.id} step={step} session={session} />)}
      </div>
      {!opened && <Pictures of={steps.filter((step): step is ToolItem => step.kind === "tool")} />}
    </div>
  );
});

export function Plan({ item }: { item: PlanItem }) {
  const mark = { completed: "✓", in_progress: "→", pending: "·" } as const;
  return (
    <ol className="flex flex-col gap-1 text-body">
      {item.entries.map((entry, index) => (
        <li key={index} className={cn(
          "flex gap-2",
          entry.status === "completed" && "text-muted-foreground line-through decoration-border-strong",
          entry.status === "pending" && "text-muted-foreground",
        )}>
          <span aria-hidden className={cn("w-3 shrink-0 text-center", entry.status === "in_progress" ? "text-flow" : entry.status === "completed" && "text-ok")}>
            {mark[entry.status]}
          </span>
          {entry.text}
        </li>
      ))}
    </ol>
  );
}
