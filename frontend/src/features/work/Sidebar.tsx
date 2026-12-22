import { memo, useEffect, useMemo, useState } from "react";
import {
  Archive, ArchiveRestore, ChevronRight, EllipsisVertical, FolderGit2, FolderMinus, FolderPlus,
  MessageSquarePlus, PencilLine, Plus, SquareTerminal, Trash2, Workflow,
} from "lucide-react";
import { cn } from "@/lib/cn";
import type { PriorFlow } from "@/types/flow";
import {
  act, archive, closeSession, open, openChat, openTerminal, removeWorktree, showSession,
} from "./actions";
import { api } from "./api";
import { AddFolder, NewWorktree } from "./dialogs";
import { loadSpaces, useData } from "./data";
import { panes, useLayout } from "./layout";
import { RUN_STATE } from "./Panes";
import { useWork } from "./store";
import type { Session, SessionState, Space } from "./types";
import { ago, IconButton, Menu, RenameBox, StateIcon, type MenuItem } from "./ui";

const URGENT: SessionState[] = ["blocked", "failed", "working", "done"];
/** The state a folded folder should show: the one that most needs a look. */
export function worst(states: SessionState[]): SessionState | undefined {
  return URGENT.find((state) => states.includes(state));
}

/** Runs worth a line: those going, and the last ones to finish today. */
export function recentRuns(runs: PriorFlow[], now = Date.now()): PriorFlow[] {
  const going = runs.filter((r) => r.status === "running" || r.status === "waiting");
  const ended = runs
    .filter((r) => !going.includes(r) && now - (r.finishedAt ?? r.startedAt) < 86_400_000)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 3);
  return [...going, ...ended];
}

export function Sidebar({ onPick }: { onPick?: () => void }) {
  const spaces = useData((s) => s.spaces);
  const sessions = useWork((s) => s.sessions);
  const runs = useData((s) => s.runs);
  const [adding, setAdding] = useState(false);
  const [archived, setArchived] = useState(false);
  const [branching, setBranching] = useState<Space | null>(null);
  const hidden = sessions.some((s) => s.archived);

  const bySpace = useMemo(() => {
    const groups = new Map<string, { sessions: Session[]; runs: PriorFlow[] }>();
    const at = (path: string) => {
      if (!groups.has(path)) groups.set(path, { sessions: [], runs: [] });
      return groups.get(path)!;
    };
    for (const session of sessions) if (!!session.archived === archived) at(session.space).sessions.push(session);
    if (!archived) for (const run of runs) if (run.project) at(run.project).runs.push(run);
    for (const group of groups.values()) {
      group.sessions.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      group.runs = recentRuns(group.runs);
    }
    return groups;
  }, [sessions, runs, archived]);

  return (
    <nav aria-label="Folders and sessions" className="flex h-full flex-col bg-card/50" onClick={(e) => {
      if ((e.target as HTMLElement).closest("[data-pick]")) onPick?.();
    }}>
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border pl-3 pr-1 text-body pointer-coarse:h-12">
        <span className="flex-1 text-muted-foreground">{archived ? "Archived chats" : "Folders"}</span>
        <IconButton label="Add a folder" onClick={() => setAdding(true)}><FolderPlus /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {spaces?.map((space) => (
          <div key={space.path} className="mb-1.5">
            <Group path={space.path} space={space} title={space.name} branch={space.branch} group={bySpace.get(space.path)}
              states={[space.path, ...space.worktrees.map((w) => w.path)].flatMap((path) => statesOf(bySpace.get(path)))}
              onWorktree={() => setBranching(space)} />
            {space.worktrees.map((tree) => (
              <Group key={tree.path} path={tree.path} space={space} title={tree.branch ?? tree.name} branch={null} worktree={tree.managed ? "managed" : "own"}
                group={bySpace.get(tree.path)} states={statesOf(bySpace.get(tree.path))} />
            ))}
          </div>
        ))}
        {spaces?.length === 0 && (
          <button type="button" onClick={() => setAdding(true)} className="w-full rounded-sm border border-dashed border-border-strong p-4 text-body text-muted-foreground hover:text-foreground">
            Add a folder to start
          </button>
        )}
      </div>
      {(hidden || archived) && (
        <button type="button" onClick={() => setArchived(!archived)}
          className="flex min-h-8 shrink-0 items-center gap-2 border-t border-border px-3 text-label text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
          <Archive className="size-3.5" />{archived ? "Back to open chats" : "Archived chats"}
        </button>
      )}
      <AddFolder opened={adding} onClose={() => setAdding(false)} />
      <NewWorktree space={branching} onClose={() => setBranching(null)} />
    </nav>
  );
}

const statesOf = (group?: { sessions: Session[]; runs: PriorFlow[] }): SessionState[] => [
  ...(group?.sessions ?? []).map((s) => s.state),
  ...(group?.runs ?? []).filter((r) => r.status !== "done" && r.status !== "failed" && r.status !== "crashed").map((r) => RUN_STATE[r.status]),
];

function Group({ path, space, title, branch, worktree, group, states, onWorktree }: {
  path: string; space: Space; title: string; branch: string | null; worktree?: "managed" | "own";
  group?: { sessions: Session[]; runs: PriorFlow[] }; states: SessionState[]; onWorktree?: () => void;
}) {
  const current = useLayout((s) => s.space === path);
  const folded = useLayout((s) => s.folded.includes(path));
  const parentFolded = useLayout((s) => !!worktree && s.folded.includes(space.path));
  const { setSpace, toggleFold } = useLayout.getState();
  if (parentFolded) return null;
  const count = (group?.sessions.length ?? 0) + (group?.runs.length ?? 0);
  const state = folded ? worst(states) : undefined;

  const actions: (MenuItem | null)[] = [
    { label: "New chat", icon: <MessageSquarePlus />, shortcut: "Alt+N", onSelect: () => void openChat(path) },
    { label: "New terminal", icon: <SquareTerminal />, onSelect: () => void openTerminal(path) },
    { label: "Run a workflow", icon: <Workflow />, onSelect: () => open(path, { kind: "workflow", ref: "" }) },
  ];
  if (space.git && onWorktree) actions.push({ label: "New worktree", icon: <FolderGit2 />, onSelect: onWorktree });
  if (worktree === "managed") {
    actions.push(null, {
      label: "Delete this worktree", icon: <Trash2 />, danger: true,
      onSelect: () => {
        if (window.confirm(`Delete the worktree ${title}? Its folder goes away. The branch stays. A worktree with changes that are not committed is kept.`)) {
          void removeWorktree(space.path, path);
        }
      },
    });
  }
  if (!worktree && !space.home) {
    actions.push(null, {
      label: "Remove from the list", hint: "The folder itself stays", icon: <FolderMinus />,
      onSelect: () => void act(api.removeSpace(path)).then(loadSpaces),
    });
  }

  return (
    <div className={cn(worktree && "ml-3")}>
      <div className={cn("group/space flex items-center rounded-sm hover:bg-muted", current && "bg-muted/60")}>
        <IconButton label={`${folded ? "Unfold" : "Fold"} ${title}`} aria-expanded={!folded} onClick={() => toggleFold(path)}
          className={cn("size-6 hover:bg-transparent", !count && !space.worktrees.length && "opacity-40")}>
          <ChevronRight className={cn("size-3! transition-transform", !folded && "rotate-90")} />
        </IconButton>
        <button type="button" data-pick title={path} onClick={() => setSpace(path)} aria-current={current || undefined}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left text-body pointer-coarse:min-h-11">
          {worktree && <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className={cn("truncate", !worktree && "font-medium")}>{title}</span>
          {branch && <span className="min-w-0 shrink-[2] truncate font-mono text-micro text-muted-foreground">{branch}</span>}
          {state && <span className="ml-auto pr-1"><StateIcon state={state} /></span>}
        </button>
        <span className="flex opacity-0 focus-within:opacity-100 group-hover/space:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
          <IconButton label={`New chat in ${title}`} data-pick className="size-6" onClick={() => void openChat(path)}><Plus /></IconButton>
          <Menu label={`Actions for ${title}`} align="start" items={actions}>
            <IconButton label={`More for ${title}`} className="size-6"><EllipsisVertical /></IconButton>
          </Menu>
        </span>
      </div>
      {!folded && count > 0 && (
        <ul className="ml-3 border-l border-border pl-1.5">
          {group!.sessions.map((session) => <SessionRow key={session.id} session={session} />)}
          {group!.runs.map((run) => <RunRow key={run.flowId} run={run} space={path} />)}
        </ul>
      )}
    </div>
  );
}

/** True when this chat, terminal or run is in the pane in focus. */
const useShown = (space: string, ref: string) => useLayout((s) => {
  if (s.space !== space) return false;
  const desk = s.desks[space];
  const tab = desk?.tabs.find((t) => t.id === desk.active);
  const view = tab && panes(tab.root).find((p) => p.id === tab.focus)?.view;
  return !!view && view.kind !== "start" && view.ref === ref;
});

const line = "group/row flex items-center rounded-sm hover:bg-muted aria-[current]:bg-muted";
const inner = "flex min-h-7 min-w-0 flex-1 items-center gap-2 pl-1.5 text-left text-body pointer-coarse:min-h-11";

const SessionRow = memo(function SessionRow({ session }: { session: Session }) {
  const [renaming, setRenaming] = useState(false);
  const shown = useShown(session.space, session.id);
  const chat = session.kind === "agent";
  const strong = session.state === "blocked" || session.state === "done" || session.state === "failed";
  if (renaming) {
    return (
      <li className="flex min-h-7 items-center px-1.5">
        <RenameBox label="New name" value={session.title} onDone={(name) => {
          setRenaming(false);
          if (name) void act(chat ? api.changeChat(session.id, { title: name }) : api.renameTerminal(session.id, name));
        }} />
      </li>
    );
  }
  return (
    <li className={line} aria-current={shown || undefined}>
      <button type="button" data-pick className={inner} title={session.title} onClick={() => showSession(session)} onDoubleClick={() => setRenaming(true)}>
        <StateIcon state={session.state} terminal={!chat} />
        <span className={cn("min-w-0 flex-1 truncate", strong ? "text-foreground" : "text-foreground/85")}>{session.title}</span>
        <span className="shrink-0 pr-1 text-micro text-muted-foreground group-hover/row:hidden pointer-coarse:hidden">
          {chat ? session.updatedAt && <Ago at={session.updatedAt} /> : session.agent ?? ""}
        </span>
      </button>
      <span className="hidden group-focus-within/row:flex group-hover/row:flex has-[[aria-expanded=true]]:flex pointer-coarse:flex">
        <Menu label={`Actions for ${session.title}`} className="w-52" items={[
          { label: "Rename", icon: <PencilLine />, onSelect: () => setRenaming(true) },
          ...(chat ? [{
            label: session.archived ? "Move back" : "Archive",
            icon: session.archived ? <ArchiveRestore /> : <Archive />,
            onSelect: () => void archive(session, !session.archived),
          }] : []),
          null,
          {
            label: chat ? "Delete" : "Close", icon: <Trash2 />, danger: true,
            onSelect: () => {
              const ask = chat ? `Delete “${session.title}”? This cannot be undone.` : `Close ${session.title}? The program in it stops.`;
              const quiet = !chat && (session.state === "idle" || session.state === "ended");
              if (quiet || window.confirm(ask)) void closeSession(session);
            },
          },
        ]}>
          <IconButton label={`More for ${session.title}`} className="size-6"><EllipsisVertical /></IconButton>
        </Menu>
      </span>
    </li>
  );
});

const RunRow = memo(function RunRow({ run, space }: { run: PriorFlow; space: string }) {
  const shown = useShown(space, run.flowId);
  return (
    <li className={line} aria-current={shown || undefined}>
      <button type="button" data-pick className={inner} title={`Run of ${run.conduitName}`} onClick={() => open(space, { kind: "run", ref: run.flowId })}>
        <StateIcon state={RUN_STATE[run.status]} />
        <span className="min-w-0 flex-1 truncate text-foreground/85">{run.conduitName}</span>
        <Workflow aria-label="Workflow" className="mr-1.5 size-3 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
});

function Ago({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <>{ago(at)}</>;
}
