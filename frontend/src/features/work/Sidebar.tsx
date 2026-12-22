import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlarmClock, Archive, ArrowLeft, CalendarClock, ChevronDown, ChevronRight, CircleCheck, EllipsisVertical, FolderDown, FolderGit2, FolderMinus, FolderPlus, FolderSearch, FolderX, GitPullRequest, History, MessageSquarePlus, Monitor, PanelLeft, PencilLine, Pin, Plus, Smartphone,
  SquareArrowOutUpRight, SquareTerminal, Trash2, Workflow,
} from "lucide-react";
import { HERE } from "@/config/env";
import { PHONE } from "@/hooks/useIsMobile";
import { useLayer } from "@/hooks/useLayer";
import { cn } from "@/lib/cn";
import { act, askWhere, attach, bring, dropLost, open, openChat, openComputer, openTerminal, removeWorktree, showSession, viewOf, workflowOf } from "./actions";
import { api, computerUrl } from "./api";
import { snoozedOnes } from "./attention";
import { AddFolder, NewWorktree } from "./dialogs";
import { showIssues } from "./Issues";
import { showPlans } from "./Later";
import { loadSpaces, useData } from "./data";
import { focusedPane, panes, sameView, useLayout } from "./layout";
import { FlowShape } from "./Line";
import { current, ListHeader, Now, readAll, whereIs } from "./Phone";
import { showPast } from "./Past";
import { toggleChosen, useChosen, useSessionItems } from "./SessionMenu";
import { choose, Several } from "./Several";
import { RUN, useWork } from "./store";
import type { Computer, Session, SessionState, Space } from "./types";
import { ago, fileName, IconButton, isTouch, labelOf, Menu, openMenu, RenameBox, StateIcon, type MenuItem } from "./ui";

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

const below = "relative mx-2.5 flex min-h-8 shrink-0 items-center gap-3 rounded-sm px-2 text-body text-muted-foreground last:mb-2 hover:bg-muted hover:text-foreground pointer-coarse:min-h-11 [&>svg]:mx-[5px]";

/** Which flows the list shows. */
type Shelf = "open" | "snoozed" | "archived";
const TITLES: Record<Shelf, string> = { open: "Flows", snoozed: "Snoozed", archived: "Archived" };

export function Sidebar({ phone, hidden, onPhone, onFind }: {
  /** It fills the screen of a phone, where it is the way to everything. */
  phone?: boolean;
  /** Something else is on that screen now. */
  hidden?: boolean;
  /** Show how to use the workspace on a phone. */
  onPhone?: () => void;
  onFind?: () => void;
}) {
  const spaces = useData((s) => s.spaces);
  const sessions = useWork((s) => s.sessions);
  const lost = useData((s) => s.lost);
  const plans = useWork((s) => s.plans.length);
  const computers = useWork((s) => s.computers);
  const [adding, setAdding] = useState(false);
  const [chosen, setShelf] = useState<Shelf>("open");
  const [branching, setBranching] = useState<Space | null>(null);
  const away = useMemo(() => snoozedOnes(sessions), [sessions]);
  const counts = { archived: sessions.some((s) => s.archived), snoozed: sessions.filter((s) => s.snoozed && !s.archived).length };
  // The last one that was snoozed has come back.
  const shelf = chosen === "snoozed" && !counts.snoozed ? "open" : chosen;
  const main = shelf === "open";

  // An archived or snoozed flow comes back when the person writes in it, and the list goes with it.
  const front = useLayout((s) => {
    const view = s.space ? focusedPane(s.space, s.desks)?.view : undefined;
    return view && "ref" in view ? (view.kind === "run" ? RUN + view.ref : view.ref) : undefined;
  });
  const inFront = sessions.find((s) => s.id === front);
  const kept = !!inFront && (inFront.archived || away.has(inFront.id));
  const before = useRef({ front, kept });
  useEffect(() => {
    if (before.current.front === front && before.current.kept && !kept && inFront) setShelf("open");
    before.current = { front, kept };
  }, [front, kept]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayer(!!phone && !hidden && !main, () => setShelf("open"));

  const { bySpace, under, pinned } = useMemo(() => {
    const groups = new Map<string, Session[]>();
    const { tops, under } = family(sessions.filter((session) =>
      shelf === (session.archived ? "archived" : away.has(session.id) ? "snoozed" : "open")));
    const pinned = !main ? [] : tops.filter((session) => session.pinned);
    for (const session of tops) {
      if (pinned.includes(session)) continue;
      const place = session.was ?? session.space;
      if (!groups.has(place)) groups.set(place, []);
      groups.get(place)!.push(session);
    }
    return { bySpace: groups, under, pinned };
  }, [sessions, away, shelf, main]);
  // Worktrees that only subflows work in. Those show under the flow they belong to.
  const borrowed = useMemo(() => new Set([...under.values()].flat().map((session) => session.space)), [under]);
  const states = (path: string) => (bySpace.get(path) ?? []).flatMap((session) => statesOf(session, under));

  // On a phone they are the end of the list, which needs all the room there is.
  const shelves = (
    <>
      {plans > 0 && main && (
        <button type="button" onClick={showPlans} className={below}>
          <CalendarClock className="size-3.5" />Planned{" "}<span className="tabular-nums">{plans}</span>
        </button>
      )}
      {main && counts.snoozed > 0 && (
        <button type="button" onClick={() => setShelf("snoozed")} className={below}>
          <AlarmClock className="size-3.5" />Snoozed{" "}<span className="tabular-nums">{counts.snoozed}</span>
        </button>
      )}
      {main && counts.archived && (
        <button type="button" onClick={() => setShelf("archived")} className={below}><Archive className="size-3.5" />Archived</button>
      )}
      {!main && (
        <button type="button" onClick={() => setShelf("open")} className={below}><ArrowLeft className="size-3.5" />Back to the open ones</button>
      )}
    </>
  );
  return (
    <nav aria-label="Folders and flows" className="flex h-full flex-col">
      {phone ? <ListHeader title={TITLES[shelf]} onAdd={() => setAdding(true)} onFind={onFind} /> : (
        <div className="flex h-9 shrink-0 items-center gap-0.5 pl-4.5 pr-3 text-body pointer-coarse:h-12">
          <span className="min-w-0 flex-1 text-muted-foreground">{main ? <NowMenu /> : TITLES[shelf]}</span>
          {HERE && onPhone && <IconButton label="Use on your phone" onClick={onPhone}><Smartphone /></IconButton>}
          <IconButton label="Add a folder" onClick={() => setAdding(true)}><FolderPlus /></IconButton>
          <IconButton label="Hide the sidebar" shortcut="Mod+B" onClick={useLayout.getState().toggleSidebar}><PanelLeft /></IconButton>
        </div>
      )}
      <div className={cn("relative min-h-0 flex-1 overflow-y-auto px-2.5 pb-3 pt-1 [scrollbar-width:thin]", phone && "pb-24")}>
        {phone && main && <Now />}
        {pinned.length > 0 && (
          <section aria-label="Pinned" className="mb-2">
            <h2 className="flex min-h-8 items-center gap-3 px-2 font-sans text-label font-semibold text-muted-foreground"><Pin className="mx-1.5 size-3" /> Pinned</h2>
            <ul>{pinned.map((session) => <Family key={session.id} session={session} under={under} />)}</ul>
          </section>
        )}
        {spaces?.filter((space) => main || [space, ...space.worktrees].some((place) => bySpace.has(place.path))).map((space) => (
          <div key={space.path} className="mb-2">
            <Group path={space.path} space={space} title={space.name} branch={space.branch} group={bySpace.get(space.path)} under={under}
              states={[space.path, ...space.worktrees.map((w) => w.path)].flatMap(states)}
              onWorktree={() => setBranching(space)} />
            {space.worktrees.filter((tree) => bySpace.has(tree.path) || (main && !borrowed.has(tree.path))).map((tree) => (
              <Group key={tree.path} path={tree.path} space={space} title={(tree.branch ?? tree.name).replace(/^atelier\//, "")} branch={null} worktree={tree.managed ? "managed" : "own"}
                group={bySpace.get(tree.path)} under={under} states={states(tree.path)} />
            ))}
          </div>
        ))}
        {lost.map(({ path, listed, trees = [] }) => ({ path, listed, group: [path, ...trees].flatMap((place) => bySpace.get(place) ?? []) }))
          .filter(({ listed, group }) => group.length > 0 || (main && listed)).map(({ path, group }) => (
            <Lost key={path} path={path} group={group} under={under} />
          ))}
        {spaces?.length === 0 && (
          <button type="button" onClick={() => setAdding(true)} className="w-full rounded-md border border-dashed border-border-strong p-4 text-body text-muted-foreground hover:text-foreground">
            Add a folder to start
          </button>
        )}
        {main && spaces?.length === 1 && (
          <button type="button" onClick={() => setAdding(true)} className="flex min-h-8 w-full items-center gap-3 rounded-sm px-2 text-left text-body text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:min-h-11">
            <FolderPlus className="mx-[5px] size-3.5 shrink-0" /> Add another folder
          </button>
        )}
        {main && computers.map((computer) => <Away key={computer.id} computer={computer} />)}
        {phone && shelves}
      </div>
      <Several key={shelf} hidden={hidden} />
      {!phone && shelves}
      <AddFolder opened={adding} onClose={() => setAdding(false)} />
      <NewWorktree space={branching} onClose={() => setBranching(null)} />
    </nav>
  );
}

/** What needs the person or goes on now, in any folder. Its place never moves, unlike a list that grows and shrinks. */
function NowMenu() {
  const sessions = useWork((s) => s.sessions);
  const spaces = useData((s) => s.spaces);
  const computers = useWork((s) => s.computers);
  const now = useMemo(() => [
    ...current(sessions).map((session) => ({ session, where: whereIs(session, sessions, spaces), go: () => showSession(session) })),
    ...computers.flatMap((c) => current(c.flows).map((session) => ({
      session, where: c.name, go: () => openComputer(c.id, session.id),
    }))),
  ], [sessions, computers, spaces]);
  if (!now.length) return "Folders";
  const working = now.filter(({ session }) => session.state === "working").length;
  const rest = now.length - working;
  return (
    <Menu label="Now" className="w-80" items={[...now.map(({ session, where, go }) => ({
      label: session.title,
      hint: [where, session.line].filter(Boolean).join(" · "),
      icon: <StateIcon state={session.state} ended={session.ended} terminal={session.kind === "terminal"} />,
      onSelect: go,
    })), ...readAll(sessions)]}>
      <button type="button" className="-ml-1.5 inline-flex h-7 max-w-full items-center gap-1 rounded-sm px-1.5 hover:bg-muted hover:text-foreground">
        <span className="truncate">
          {rest > 0 && <span className="text-foreground">{rest} to see</span>}
          {rest > 0 && working > 0 && " · "}
          {working > 0 && `${working} working`}
        </span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
    </Menu>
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
    { label: "Earlier conversations", hint: "From Claude Code, Codex and others", icon: <History />, onSelect: () => showPast(path) },
    ...(space.git ? [{ label: "Issues and pull requests", icon: <GitPullRequest />, onSelect: () => showIssues(path) }] : []),
    { label: "Run a workflow", icon: <Workflow />, onSelect: () => open(path, { kind: "workflow", ref: "" }) },
  ];
  if (space.git && onWorktree) actions.push({ label: "New worktree", icon: <FolderGit2 />, onSelect: onWorktree });
  if (worktree === "managed") {
    actions.push({
      label: `Bring its work to ${space.name}`, hint: "To the files there. Nothing is committed.", icon: <FolderDown />,
      onSelect: () => void bring(space.path, path),
    }, null, {
      label: "Delete this worktree", icon: <Trash2 />, danger: true,
      onSelect: () => {
        if (window.confirm(`Delete the worktree ${title}? Its folder goes away. A branch with commits of its own stays. A worktree with changes that are not committed is kept.`)) {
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
    <div>
      <div onContextMenu={openMenu} className="group/space flex items-center rounded-sm pr-1 hover:bg-muted">
        <IconButton label={`${folded ? "Unfold" : "Fold"} ${title}`} aria-expanded={!folded} onClick={() => toggleFold(path)}
          className={cn("w-10 hover:bg-transparent", !count && !space.worktrees.length && "opacity-40")}>
          <ChevronRight className={cn("size-3! transition-transform", !folded && "rotate-90")} />
        </IconButton>
        <button type="button" title={path} aria-current={current || undefined}
          // On a phone the folder itself shows nothing, so its name folds it.
          onClick={() => (window.matchMedia(PHONE).matches ? toggleFold(path) : setSpace(path))}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 pl-1 text-left text-body pointer-coarse:min-h-11">
          {worktree && <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className={cn("truncate font-semibold", !current && "text-muted-foreground")}>{title}</span>
          {branch && <span className="min-w-0 shrink-[2] truncate font-mono text-micro text-muted-foreground">{branch}</span>}
          {state && <span className="ml-auto pr-1"><StateIcon state={state} /></span>}
        </button>
        <span className="hidden group-focus-within/space:flex group-hover/space:flex has-[[aria-expanded=true]]:flex pointer-coarse:flex">
          <IconButton label={`New flow in ${title}`} className="size-6" onClick={() => void openChat(path)}><Plus /></IconButton>
          <Menu label={`Actions for ${title}`} align="start" items={actions}>
            <IconButton label={`More for ${title}`} className="size-6"><EllipsisVertical /></IconButton>
          </Menu>
        </span>
      </div>
      {!folded && count > 0 && (
        <ul>
          {(all ? group : shown).map((session) => <Family key={session.id} session={session} under={under} />)}
          {rest > 0 && (
            <li><button type="button" onClick={() => setAll(!all)}
              className="min-h-7 pl-11 text-label text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
              {all ? "Show fewer runs" : `${rest} more run${rest === 1 ? "" : "s"}`}
            </button></li>
          )}
        </ul>
      )}
    </div>
  );
}

/** A folder that is not where it was, with the flows that wait for it. */
function Lost({ path, group = [], under }: { path: string; group?: Session[]; under: Map<string, Session[]> }) {
  const name = fileName(path);
  return (
    <section aria-label={name} className="mb-1.5">
      <div onContextMenu={openMenu} className="flex items-center rounded-sm hover:bg-muted">
        <button type="button" title={path} onClick={() => askWhere(path)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-3 pl-2 text-left text-body pointer-coarse:min-h-11">
          <FolderX className="mx-[5px] size-3.5 shrink-0 text-warning" />
          <span className="truncate font-semibold">{name}</span>
          <span className="shrink-0 text-label text-muted-foreground">not found</span>
        </button>
        <Menu label={`Actions for ${name}`} align="start" items={[
          { label: "Show where it is now", icon: <FolderSearch />, onSelect: () => askWhere(path) },
          { label: "Remove from the list", hint: group.length ? "Its flows go to the archive" : undefined, icon: <FolderMinus />,
            onSelect: () => void dropLost(path, group) },
        ]}>
          <IconButton label={`More for ${name}`} className="size-6"><EllipsisVertical /></IconButton>
        </Menu>
      </div>
      <ul>
        {group.map((session) => <Family key={session.id} session={session} under={under} />)}
      </ul>
    </section>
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
function Family({ session, under, sub }: {
  session: Session; under: Map<string, Session[]>;
  /** It is a subflow itself. */
  sub?: boolean;
}) {
  const flows = under.get(session.id);
  const [chosen, setChosen] = useState<boolean>();
  const near = useLayout((s) => [session, ...(flows ?? [])].some((one) => shows(one)(s)));
  if (!flows) return <SessionRow session={session} sub={sub} lit={near && !sub} />;
  const busy = ["idle", "done"].includes(session.state) && flows.some((flow) => statesOf(flow, under).some((state) => state === "working" || state === "blocked"));
  const opened = chosen ?? (near || flows.some((flow) => worst(statesOf(flow, under))));
  const lit = near && !sub;
  return (
    <>
      <SessionRow session={session} sub={sub} lit={lit} busy={busy} flows={flows.length} opened={opened} onFold={() => setChosen(!opened)} />
      {opened && (
        <li className={cn("relative", lit && "on-page mb-1 rounded-b-md bg-card px-1 pb-1.5", !lit && !sub && "mb-1")}>
          <svg aria-hidden viewBox="0 0 20 20" preserveAspectRatio="none" className="flow-fork"><path d="M0 0C0 12 20 7 20 20" vectorEffect="non-scaling-stroke" /></svg>
          <ul aria-label={`Subflows of ${session.title}`} className="flow-twigs">
            {flows.map((flow) => <Family key={flow.id} session={flow} under={under} sub />)}
          </ul>
        </li>
      )}
    </>
  );
}

/** Whether a flow's agent takes pictures, as far as this page knows. Others read them as files. */
const sees = (flow: string) => {
  const detail = useWork.getState().chats[flow]?.detail;
  return !!detail && "images" in detail && detail.images;
};

const SessionRow = memo(function SessionRow({ session, sub, lit, busy, flows = 0, opened, onFold }: {
  session: Session;
  sub?: boolean;
  /** It, or a subflow of it, is what shows now, so it is a piece of the page. */
  lit?: boolean;
  /** Its subflows are at work, so it is too. */
  busy?: boolean;
  /** How many subflows it has, and whether they show. */
  flows?: number; opened?: boolean; onFold?: () => void;
}) {
  const { items, rename, box } = useSessionItems(session);
  const shown = useLayout(shows(session));
  const chosen = useChosen((s) => s.ids.includes(session.id));
  const [over, setOver] = useState(false);
  const takes = session.kind === "agent" && !session.archived && !workflowOf(session.harness);
  const lasts = session.kind !== "terminal";
  const small = sub || !lasts;
  const state = busy ? "working" : session.state;
  const workflow = session.kind === "run" || !!workflowOf(session.harness);
  const label = `${workflow ? "Workflow, " : ""}${labelOf(state, session.ended)}`;
  if (box) return <li className="flex min-h-9 items-center px-2 pointer-coarse:min-h-11">{box}</li>;
  const how = state === "blocked" ? <span aria-hidden className="rounded-sm bg-sign px-1.5 py-0.5 text-micro font-bold leading-4 text-sign-foreground">{sub ? "?" : "Needs you"}</span>
    : state === "failed" ? <span aria-hidden className="font-semibold text-destructive">Failed</span>
    : lasts ? session.updatedAt && <Ago at={session.updatedAt} /> : session.agent;
  const right = <span className="shrink-0 text-label tabular-nums text-muted-foreground">{how}</span>;
  return (
    <li data-session={session.id} aria-current={shown || undefined} onContextMenu={openMenu}
      className={cn("group/row relative flex items-center rounded-md transition-colors", sub ? "flow-twig rounded-sm aria-[current]:bg-muted hover:bg-muted" : lit ? cn("on-page bg-card", opened ? "rounded-b-none" : "shadow-sm") : "hover:bg-muted",
        chosen && "bg-accent!", over && "ring-2 ring-flow ring-inset")}
      onDragOver={(e) => {
        if (!takes || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!takes || !e.dataTransfer.files.length) return;
        e.preventDefault();
        for (const file of e.dataTransfer.files) void attach(session.id, file, sees(session.id));
        showSession(session);
      }}>
      <button type="button" title={session.title} aria-pressed={chosen || undefined} onDoubleClick={rename}
        className={cn("flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 text-left", small ? "min-h-8 text-body pointer-coarse:min-h-11" : "min-h-13 py-1.5 phone:min-h-15", sub && "pl-[calc(var(--x)+14px)]")}
        // The browser would mark text up to here.
        onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
        onClick={(e) => { if (!choose(e, session.id)) showSession(session); }}>
        {chosen ? <CircleCheck role="img" aria-label="Chosen" className={cn("z-[2] size-4 shrink-0 text-primary", sub ? "absolute left-[calc(var(--x)-8px)] rounded-full bg-accent" : "mx-1")} />
          : sub ? <span role="img" aria-label={label} data-dot={state === "idle" && session.ended === "failed" ? "failed" : state} className="flow-dot" />
          : lasts ? <FlowShape id={session.id} shape={workflow ? "workflow" : flows ? "split" : "chat"} state={state} ended={session.ended} label={label} />
          : <span className="flex w-6 justify-center"><StateIcon state={session.state} terminal /></span>}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={cn("min-w-0 flex-1 truncate", !small && "text-item font-semibold leading-5", sub && shown && "font-semibold")}>{session.title}</span>
            {(small || !session.line) && right}
          </span>
          {!small && session.line && (
            <span className="mt-px flex items-center gap-2 leading-5">
              <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{session.line}</span>{right}
            </span>
          )}
        </span>
      </button>
      {flows > 0 && (
        <button type="button" onClick={onFold} aria-expanded={opened} aria-label={`${opened ? "Hide" : "Show"} ${flows} subflow${flows === 1 ? "" : "s"}`}
          className="mr-1.5 flex h-7 shrink-0 items-center gap-0.5 rounded-sm px-1 text-label tabular-nums text-muted-foreground hover:text-foreground pointer-coarse:h-11 pointer-coarse:px-2">
          {flows}<ChevronRight className={cn("size-3 transition-transform", opened && "rotate-90")} />
        </button>
      )}
      <span className={cn("absolute top-1 hidden rounded-sm bg-muted group-focus-within/row:flex group-hover/row:flex has-[[aria-expanded=true]]:flex pointer-coarse:static pointer-coarse:flex pointer-coarse:bg-transparent",
        flows ? "right-10" : "right-1")}>
        <Menu label={`Actions for ${session.title}`} side={isTouch() ? "left" : undefined}
          items={isTouch() ? [{ label: "Choose several", icon: <CircleCheck />, onSelect: () => toggleChosen(session.id) }, ...items] : items}>
          <IconButton label={`More for ${session.title}`} className="size-6"><EllipsisVertical /></IconButton>
        </Menu>
      </span>
    </li>
  );
});

const FEW = 8;
const SAY: Partial<Record<Computer["state"], [string, string]>> = {
  connecting: ["Connecting", "Atelier is looking for it"],
  away: ["Away", "It does not answer. Atelier finds it again when it is awake and on the same network."],
  refused: ["Not paired", "It does not know this computer any more. Connect it again, or remove it from the list."],
};

/** Another computer with its flows. Each opens on that computer's own page, in a tab of its own. */
function Away({ computer }: { computer: Computer }) {
  const { id, name, state, flows } = computer;
  const folded = useLayout((s) => s.folded.includes(id));
  const [renaming, setRenaming] = useState(false);
  const [all, setAll] = useState(false);
  const { tops, under } = useMemo(() => family(flows), [flows]);
  const few = tops.filter((flow, index) => index < FEW || worst(statesOf(flow, under)));
  const need = folded ? worst(flows.map((flow) => flow.state)) : undefined;
  const said = SAY[state];
  if (renaming) {
    return <div className="flex min-h-8 items-center px-1.5"><RenameBox label="New name" value={name} onDone={(next) => {
      setRenaming(false);
      if (next) void act(api.renameComputer(id, next));
    }} /></div>;
  }
  return (
    <section aria-label={name} className="mb-1.5 pt-1.5">
      <div onContextMenu={openMenu} className="group/space flex items-center rounded-sm hover:bg-muted">
        <button type="button" aria-expanded={!folded} onClick={() => useLayout.getState().toggleFold(id)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 pl-3.5 text-left text-body pointer-coarse:min-h-11">
          <ChevronRight className={cn("mr-1.5 size-3 shrink-0 text-muted-foreground transition-transform", !folded && "rotate-90")} />
          <Monitor className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-semibold">{name}</span>
          {said && <span title={said[1]} className={cn("ml-auto shrink-0 pr-1 text-micro", state === "refused" ? "text-destructive" : "text-muted-foreground")}>{said[0]}</span>}
          {!said && need && <span className="ml-auto pr-1"><StateIcon state={need} /></span>}
        </button>
        <span className="hidden group-focus-within/space:flex group-hover/space:flex has-[[aria-expanded=true]]:flex pointer-coarse:flex">
          <Menu label={`Actions for ${name}`} items={[
            { label: "Open it", icon: <SquareArrowOutUpRight />, onSelect: () => openComputer(id) },
            { label: "Rename", icon: <PencilLine />, onSelect: () => setRenaming(true) },
            null,
            { label: "Remove from the list", hint: "Its flows stay on that computer", icon: <Trash2 />, onSelect: () => void act(api.removeComputer(id)) },
          ]}>
            <IconButton label={`More for ${name}`} className="size-6"><EllipsisVertical /></IconButton>
          </Menu>
        </span>
      </div>
      {!folded && (
        <ul className={cn(state !== "open" && "opacity-60")}>
          {(all ? tops : few).map((flow) => {
            const shown = worst(statesOf(flow, under)) ?? flow.state;
            return (
              <li key={flow.id}>
                <a href={computerUrl(id, flow.id)} target="_blank" rel="noopener" title={`${flow.title}, in ${flow.space}`}
                  className="flex min-h-9 items-center gap-3 rounded-md px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-11">
                  <span className="flex w-6 shrink-0 justify-center"><StateIcon state={shown} ended={flow.ended} /></span>
                  <span className="min-w-0 flex-1 truncate">{flow.title}</span>
                  <span className="max-w-24 shrink-0 truncate text-label text-muted-foreground">{flow.space}</span>
                </a>
              </li>
            );
          })}
          {tops.length > few.length && (
            <li><button type="button" onClick={() => setAll(!all)} className="min-h-7 pl-11 text-label text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
              {all ? "Show fewer" : `${tops.length - few.length} more`}
            </button></li>
          )}
          {!tops.length && state === "open" && <li className="py-1 pl-11 text-label text-muted-foreground">No flows there yet.</li>}
        </ul>
      )}
    </section>
  );
}

function Ago({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <>{ago(at)}</>;
}
