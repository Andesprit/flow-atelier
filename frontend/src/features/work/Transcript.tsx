import { memo, useMemo, useState, type ReactNode } from "react";
import {
  ArrowRightLeft, Brain, ChevronRight, FileText, Globe, History, ListTodo, PencilLine,
  Search, ShieldCheck, ShieldX, SquareTerminal, Trash2, Wrench,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { act, open, openNamed } from "./actions";
import { api } from "./api";
import { filesChanged } from "./data";
import { DiffView } from "./DiffView";
import { parseDiff } from "./diff";
import { CopyIcon, Markdown } from "./Markdown";
import type { AskItem, Item, PlanItem, TextItem, ToolItem, TurnEndItem, UserItem } from "./types";
import { Counts, fileName, IconButton, took } from "./ui";

type Step = ToolItem | TextItem | AskItem;
export type Block =
  | { kind: "steps"; id: string; steps: Step[] }
  | { kind: "item"; id: string; item: Exclude<Item, ToolItem | AskItem> };

/** Put the agent's steps between two texts into one block. Open questions are left out: they have their own place. */
export function blocks(items: Item[]): Block[] {
  const result: Block[] = [];
  for (const item of items) {
    if (item.kind === "ask" && item.answer === null) continue;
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

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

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
  execute: SquareTerminal, think: Brain, fetch: Globe,
};

function Fold({ icon, title, end, children, start = false, tone }: {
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

const Output = ({ children }: { children: string }) => (
  <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-card p-2 font-mono text-label">{children}</pre>
);

/** What a step did, in full. */
export function StepBody({ step }: { step: Pick<ToolItem, "patch" | "command" | "text" | "paths" | "title"> }) {
  return (
    <div className="flex flex-col gap-1.5">
      {step.command && <Output>{`$ ${step.command}`}</Output>}
      {step.patch && (
        <div className="max-h-[28rem] overflow-auto rounded-sm border border-border bg-card">
          <DiffView patch={step.patch} path={step.paths?.[0]?.path ?? step.title} />
        </div>
      )}
      {step.text && <Output>{step.text}</Output>}
    </div>
  );
}

const StepRow = memo(function StepRow({ step }: { step: Step }) {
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
  return (
    <Fold
      icon={<Icon className={cn(
        failed && "text-destructive",
        (tool.status === "pending" || tool.status === "in_progress") && "animate-pulse text-primary",
      )} />}
      title={<span className={tool.command ? "font-mono text-label" : undefined}>{tool.command ?? tool.title}</span>}
      end={
        <>
          {lines.length > 0 && (
            <Counts added={lines.filter((l) => l.kind === "add").length} removed={lines.filter((l) => l.kind === "del").length} />
          )}
          {failed && <span className="shrink-0 text-label text-destructive">{tool.exitCode ? `exit ${tool.exitCode}` : "failed"}</span>}
        </>
      }
    >
      {(tool.patch || tool.text || tool.command) && <StepBody step={tool} />}
    </Fold>
  );
});

const LIVE_STEPS = 4;

const Steps = memo(function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [opened, setOpened] = useState(false);
  // A finished group is one line. A running one shows its last steps as they happen.
  const folded = live ? steps.slice(0, -LIVE_STEPS) : steps.length > 2 ? steps : [];
  const shown = opened ? steps : steps.slice(folded.length);
  return (
    <div className="my-1">
      {folded.length > 0 && (
        <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}
          className="flex min-h-7 w-full items-center gap-2 rounded-sm px-1.5 text-left text-body text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:min-h-10">
          <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", opened && "rotate-90")} />
          <span className="truncate">{summarise(opened ? steps : folded)}</span>
        </button>
      )}
      <div className={cn(folded.length > 0 && opened && "ml-3 border-l border-border pl-2")}>
        {shown.map((step) => <StepRow key={step.id} step={step} />)}
      </div>
    </div>
  );
});

const restoreFiles = async (session: string, message: string) => {
  if (!window.confirm("Put this folder's files back as they were before this message? Changes made after it are undone, yours too.")) return;
  await act(api.rewind(session, message));
  filesChanged();
};

const User = memo(function User({ item, session, busy }: { item: UserItem; session: string; busy: boolean }) {
  return (
    <div className="group/user mt-6 flex flex-col items-end first:mt-0">
      <div className="max-w-[85%] rounded-md bg-muted px-3.5 py-2.5">
        {item.images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {item.images.map((image, index) => (
              <img key={index} alt="Attached" src={`data:${image.mime};base64,${image.data}`}
                className="max-h-48 max-w-full rounded-sm border border-border" />
            ))}
          </div>
        )}
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{item.text}</p>
      </div>
      <div className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/user:opacity-100 pointer-coarse:opacity-100">
        {item.snapshot && (
          <IconButton label="Restore files to before this message" disabled={busy}
            onClick={() => void restoreFiles(session, item.id)}>
            <History />
          </IconButton>
        )}
        <CopyIcon text={item.text} label="Copy message" />
      </div>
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
          <span aria-hidden className={cn("w-3 shrink-0 text-center", entry.status === "in_progress" ? "text-primary" : entry.status === "completed" && "text-ok")}>
            {mark[entry.status]}
          </span>
          {entry.text}
        </li>
      ))}
    </ol>
  );
}

const TurnEnd = memo(function TurnEnd({ item, space, session, busy }: {
  item: TurnEndItem; space: string; session: string; busy: boolean;
}) {
  const [all, setAll] = useState(false);
  const { files, before, after } = item;
  const ended = { cancelled: "Stopped after", refusal: "The agent declined after", max_tokens: "Ran out of room after", max_turn_requests: "Reached its step limit after" }[item.reason] ?? "Worked for";
  const message = item.id.replace(/-end$/, "");
  const shown = all ? files : files.slice(0, 6);
  const review = (path?: string) => {
    if (!before || !after) return;
    open(space, {
      kind: "changes", ref: `turn:${before}`, path, stamp: Date.now(),
      turn: { before, after, files, title: "Changes in one turn" },
    });
  };
  return (
    <div className="mb-2 mt-3">
      <p className="text-label text-muted-foreground">{ended} {took(item.seconds)}</p>
      {files.length > 0 && (
        <div className="mt-2 rounded-sm border border-border">
          <div className="flex min-h-9 items-center gap-2 border-b border-border px-3 text-body">
            <span className="flex-1 font-medium">{plural(files.length, "file")} changed</span>
            <button type="button" className="rounded-sm px-2 py-1 text-primary hover:bg-muted" onClick={() => review()}>Review</button>
            <button type="button" disabled={busy} className="rounded-sm px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
              onClick={() => void restoreFiles(session, message)}>Undo</button>
          </div>
          <ul className="p-1">
            {shown.map((file) => (
              <li key={file.path}>
                <button type="button" onClick={() => review(file.path)} title={file.path}
                  className="flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-10">
                  <span className="truncate">{fileName(file.path)}</span>
                  <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{file.path.slice(0, -fileName(file.path).length - 1)}</span>
                  <Counts added={file.added} removed={file.removed} />
                </button>
              </li>
            ))}
            {files.length > shown.length && (
              <li><button type="button" onClick={() => setAll(true)} className="min-h-7 px-2 text-body text-muted-foreground hover:text-foreground">
                Show {files.length - shown.length} more
              </button></li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
});

const PAGE = 120;

export const Transcript = memo(function Transcript({ items, session, space, working, pinned }: {
  items: Item[];
  session: string;
  space: string;
  working: boolean;
  /** The plan shown above the message box, so not here too. */
  pinned?: string;
}) {
  const [limit, setLimit] = useState(PAGE);
  const all = useMemo(() => blocks(items), [items]);
  const shown = all.slice(-limit);
  const onFile = useMemo(() => (path: string, line?: number) => openNamed(space, path, line), [space]);
  return (
    <>
      {all.length > shown.length && (
        <button type="button" onClick={() => setLimit(limit + PAGE)}
          className="mx-auto mb-4 block rounded-sm px-3 py-1.5 text-body text-muted-foreground hover:bg-muted">
          Show earlier messages
        </button>
      )}
      {shown.map((block, index) => {
        if (block.kind === "steps") {
          return <Steps key={block.id} steps={block.steps} live={working && index === shown.length - 1} />;
        }
        const { item } = block;
        switch (item.kind) {
          case "user":
            return <User key={item.id} item={item} session={session} busy={working} />;
          case "assistant":
            return (
              <div key={item.id} className="my-2 text-sm leading-relaxed">
                <Markdown text={item.text} onFile={onFile} />
              </div>
            );
          case "plan":
            return item.id === pinned ? null : (
              <Fold key={item.id} icon={<ListTodo />} title={`Plan: ${item.entries.filter((e) => e.status === "completed").length} of ${item.entries.length} done`}>
                <Plan item={item} />
              </Fold>
            );
          case "notice":
            return (
              <p key={item.id} role={item.tone === "error" ? "alert" : undefined}
                className={cn("my-3 whitespace-pre-wrap break-words rounded-sm border px-3 py-2 text-body",
                  item.tone === "error" ? "border-destructive/60 text-destructive" : "border-border text-muted-foreground")}>
                {item.text}
                {/* Only as the last thing said: later it would undo newer work too. */}
                {item.snapshot && index === shown.length - 1 && (
                  <button type="button" className="ml-2 rounded-sm text-primary hover:underline"
                    onClick={() => void act(api.rewind(session, item.id)).then(filesChanged)}>Undo</button>
                )}
              </p>
            );
          case "turn_end":
            return <TurnEnd key={item.id} item={item} space={space} session={session} busy={working} />;
          default:
            return null;
        }
      })}
    </>
  );
});
