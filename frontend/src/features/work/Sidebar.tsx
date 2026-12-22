import { memo, useEffect, useMemo, useState } from "react";
import {
  Archive, ArchiveRestore, ChevronRight, CopyPlus, EllipsisVertical, FolderGit2, FolderMinus, FolderPlus,
  MessageSquarePlus, PencilLine, Plus, Split, SquareTerminal, Trash2, Workflow,
} from "lucide-react";
import { cn } from "@/lib/cn";
import {
  act, archive, closeSession, copyChat, open, openChat, openTerminal, removeWorktree, rename, showSession, sideFlow, viewOf, workflowOf,
} from "./actions";
import { api } from "./api";
import { AddFolder, NewWorktree } from "./dialogs";
import { loadSpaces, useData } from "./data";
import { panes, sameView, useLayout } from "./layout";
import { useWork } from "./store";
import type { Session, SessionState, Space } from "./types";
import { ago, IconButton, Menu, RenameBox, StateIcon, type MenuItem } from "./ui";

const URGENT: SessionState[] = ["blocked", "failed", "working", "done"];
/** The state a folded folder should show: the one that most needs a look. */
export function worst(states: SessionState[]): SessionState | undefined {
  return URGENT.find((state) => states.includes(state));
}

/** Split off the runs that need no line: read, over, and not among the last three. */
export function worthALine(sessions: Session[]): { shown: Session[]; rest: number } {
  const old = sessions.filter((s) => s.kind === "run" && s.state === "idle")
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(3);
  return { shown: sessions.filter((s) => !old.includes(s)), rest: old.length };
}

/** Put each flow's subflows under it, in any folder. One whose flow is not in the list stands by itself. */
export function family(sessions: Session[]): { tops: Session[]; under: Map<string, Session[]> } {
  const known = new Set(sessions.map((s) => s.id));
  const under = new Map<string, Session[]>();
  const tops = sessions.filter((session) => {
    if (!session.parent || !known.has(session.parent)) return true;
    under.set(session.parent, [...(under.get(session.parent) ?? []), session]);
    return false;
  });
  tops.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  for (const flows of under.values()) flows.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  return { tops, under };
}

/** Every state in a flow and its subflows. */
const statesOf = (session: Session, under: Map<string, Session[]>): SessionState[] =>
  [session.state, ...(under.get(session.id) ?? []).flatMap((child) => statesOf(child, under))];

export function Sidebar({ onPick }: { onPick?: () => void }) {
  const spaces = useData((s) => s.spaces);
  const sessions = useWork((s) => s.sessions);
  const [adding, setAdding] = useState(false);
  const [archived, setArchived] = useState(false);
  const [branching, setBranching] = useState<Space | null>(null);
  const hidden = sessions.some((s) => s.archived);

  const { bySpace, under } = useMemo(() => {
    const groups = new Map<string, Session[]>();
    const { tops, under } = family(sessions.filter((session) => !!session.archived === archived));
    for (const session of tops) {
      if (!groups.has(session.space)) groups.set(session.space, []);
      groups.get(session.space)!.push(session);
    }
    return { bySpace: groups, under };
  }, [sessions, archived]);
  const states = (path: string) => (bySpace.get(path) ?? []).flatMap((session) => statesOf(session, under));

  return (
    <nav aria-label="Folders and flows" className="flex h-full flex-col bg-card/50" onClick={(e) => {
      if ((e.target as HTMLElement).closest("[data-pick]")) onPick?.();
    }}>
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border pl-3 pr-1 text-body pointer-coarse:h-12">
        <span className="flex-1 text-muted-foreground">{archived ? "Archived" : "Folders"}</span>
        <IconButton label="Add a folder" onClick={() => setAdding(true)}><FolderPlus /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {spaces?.map((space) => (
          <div key={space.path} className="mb-1.5">
            <Group path={space.path} space={space} title={space.name} branch={space.branch} group={bySpace.get(space.path)} under={under}
              states={[space.path, ...space.worktrees.map((w) => w.path)].flatMap(states)}
              onWorktree={() => setBranching(space)} />
            {space.worktrees.map((tree) => (
              <Group key={tree.path} path={tree.path} space={space} title={tree.branch ?? tree.name} branch={null} worktree={tree.managed ? "managed" : "own"}
                group={bySpace.get(tree.path)} under={under} states={states(tree.path)} />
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
          <Archive className="size-3.5" />{archived ? "Back to the open ones" : "Archived"}
        </button>
      )}
      <AddFolder opened={adding} onClose={() => setAdding(false)} />
      <NewWorktree space={branching} onClose={() => setBranching(null)} />
    </nav>
  );
}

function Group({ path, space, title, branch, worktree, group = [], under, states, onWorktree }: {
  path: string; space: Space; title: string; branch: string | null; worktree?: "managed" | "own";
  group?: Session[]; under: Map<string, Session[]>; states: SessionState[]; onWorktree?: () => void;
}) {
  const current = useLayout((s) => s.space === path);
  const folded = useLayout((s) => s.folded.includes(path));
  const parentFolded = useLayout((s) => !!worktree && s.folded.includes(space.path));
  const { setSpace, toggleFold } = useLayout.getState();
  const [all, setAll] = useState(false);
  if (parentFolded) return null;
  const count = group.length;
  const { shown, rest } = worthALine(group);
  const state = folded ? worst(states) : undefined;

  const actions: (MenuItem | null)[] = [
    { label: "New flow", icon: <MessageSquarePlus />, shortcut: "Alt+N", onSelect: () => void openChat(path) },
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
          <IconButton label={`New flow in ${title}`} data-pick className="size-6" onClick={() => void openChat(path)}><Plus /></IconButton>
          <Menu label={`Actions for ${title}`} align="start" items={actions}>
            <IconButton label={`More for ${title}`} className="size-6"><EllipsisVertical /></IconButton>
          </Menu>
        </span>
      </div>
      {!folded && count > 0 && (
        <ul className="ml-3 border-l border-border pl-1.5">
          {(all ? group : shown).map((session) => <Family key={session.id} session={session} under={under} />)}
          {rest > 0 && (
            <li><button type="button" onClick={() => setAll(!all)}
              className="min-h-7 pl-1.5 text-label text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
              {all ? "Show fewer runs" : `${rest} more run${rest === 1 ? "" : "s"}`}
            </button></li>
          )}
        </ul>
      )}
    </div>
  );
}

/** True when this chat, terminal or run is in the pane in focus. */
const shows = (session: Session) => (s: ReturnType<typeof useLayout.getState>) => {
  if (s.space !== session.space) return false;
  const desk = s.desks[session.space];
  const tab = desk?.tabs.find((t) => t.id === desk.active);
  const view = tab && panes(tab.root).find((p) => p.id === tab.focus)?.view;
  return !!view && sameView(view, viewOf(session));
};

/** A flow with its subflows below it. They fold away when they are all over and none is being looked at. */
function Family({ session, under }: { session: Session; under: Map<string, Session[]> }) {
  const flows = under.get(session.id);
  const [chosen, setChosen] = useState<boolean>();
  const near = useLayout((s) => !!flows && [session, ...flows].some((one) => shows(one)(s)));
  if (!flows) return <SessionRow session={session} />;
  const opened = chosen ?? (near || flows.some((flow) => worst(statesOf(flow, under))));
  return (
    <>
      <SessionRow session={session} flows={flows.length} opened={opened} onFold={() => setChosen(!opened)} />
      {opened && (
        <li>
          <ul aria-label={`Subflows of ${session.title}`} className="ml-3 border-l border-border pl-1">
            {flows.map((flow) => <Family key={flow.id} session={flow} under={under} />)}
          </ul>
        </li>
      )}
    </>
  );
}

const line = "group/row flex items-center rounded-sm hover:bg-muted aria-[current]:bg-muted";
const inner = "flex min-h-7 min-w-0 flex-1 items-center gap-2 pl-1.5 text-left text-body pointer-coarse:min-h-11";

const SessionRow = memo(function SessionRow({ session, flows = 0, opened, onFold }: {
  session: Session;
  /** How many subflows it has, and whether they show. */
  flows?: number; opened?: boolean; onFold?: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const shown = useLayout(shows(session));
  const lasts = session.kind !== "terminal";
  const run = session.kind === "run";
  const strong = session.state === "blocked" || session.state === "done" || session.state === "failed";
  if (renaming) {
    return (
      <li className="flex min-h-7 items-center px-1.5">
        <RenameBox label="New name" value={session.title} onDone={(name) => {
          setRenaming(false);
          if (name) void rename(session, name);
        }} />
      </li>
    );
  }
  return (
    <li className={line} aria-current={shown || undefined}>
      <button type="button" data-pick className={inner} title={session.title} onClick={() => showSession(session)} onDoubleClick={() => setRenaming(true)}>
        <StateIcon state={session.state} terminal={!lasts} />
        <span className={cn("min-w-0 flex-1 truncate", strong ? "text-foreground" : "text-foreground/85")}>{session.title}</span>
        {(run || workflowOf(session.harness)) && <Workflow role="img" aria-label="Workflow" className="size-3 shrink-0 text-muted-foreground" />}
        <span className="shrink-0 pr-1 text-micro text-muted-foreground group-hover/row:hidden pointer-coarse:hidden">
          {lasts ? session.updatedAt && <Ago at={session.updatedAt} /> : session.agent ?? ""}
        </span>
      </button>
      {flows > 0 && (
        <button type="button" onClick={onFold} aria-expanded={opened} aria-label={`${opened ? "Hide" : "Show"} ${flows} subflow${flows === 1 ? "" : "s"}`}
          className="flex h-6 shrink-0 items-center gap-0.5 rounded-sm px-1 text-micro tabular-nums text-muted-foreground hover:text-foreground pointer-coarse:h-11 pointer-coarse:px-2">
          {flows}<ChevronRight className={cn("size-3 transition-transform", opened && "rotate-90")} />
        </button>
      )}
      <span className="hidden group-focus-within/row:flex group-hover/row:flex has-[[aria-expanded=true]]:flex pointer-coarse:flex">
        <Menu label={`Actions for ${session.title}`} className="w-52" items={[
          { label: "Rename", icon: <PencilLine />, onSelect: () => setRenaming(true) },
          ...(session.kind === "agent" && !session.archived && !workflowOf(session.harness) ? [{
            label: "Ask on the side", hint: "In a subflow that knows this one", icon: <Split />,
            onSelect: () => void sideFlow(session.space, session.id),
          }] : []),
          ...(session.kind === "agent" ? [{
            label: "Make a copy", icon: <CopyPlus />, onSelect: () => void copyChat(session.space, session.id),
          }] : []),
          ...(lasts ? [{
            label: session.archived ? "Move back" : "Archive",
            icon: session.archived ? <ArchiveRestore /> : <Archive />,
            onSelect: () => void archive(session, !session.archived),
          }] : []),
          null,
          {
            label: lasts ? "Delete" : "Close", icon: <Trash2 />, danger: true,
            onSelect: () => {
              const ask = lasts ? `Delete “${session.title}”${flows ? ` and its ${flows === 1 ? "subflow" : `${flows} subflows`}` : ""}? This cannot be undone.` : `Close ${session.title}? The program in it stops.`;
              const quiet = !lasts && (session.state === "idle" || session.state === "ended");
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

function Ago({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <>{ago(at)}</>;
}
