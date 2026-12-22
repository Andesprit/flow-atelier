import { lazy, memo, Suspense, useRef, type ReactNode } from "react";
import {
  AppWindow, Columns2, FileText, GitCompare, History, Maximize2, MessageSquare, MessageSquarePlus, Minimize2,
  SquareTerminal, Workflow, X,
} from "lucide-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { cn } from "@/lib/cn";
import { open, openChat, openTerminal, viewOf } from "./actions";
import { api } from "./api";
import { BrowserPane } from "./BrowserPane";
import { ChangesPane } from "./ChangesPane";
import { ChatPane } from "./ChatPane";
import { placeOf, useData } from "./data";
import {
  closePane, focusPane, setRatio, split, toggleZoom, useLayout,
  type Node, type Pane, type Split, type Tab, type View,
} from "./layout";
import { showPast } from "./Past";
import { RunPane } from "./RunPane";
import { RUN, useWork } from "./store";
import type { Session } from "./types";
import { keyOf, setUnsaved, useUnsaved } from "./unsaved";
import { fileName, IconButton, keys, StateIcon } from "./ui";
import { WorkflowPane } from "./WorkflowPane";

const TerminalPane = lazy(() => import("./TerminalPane"));
const FilePane = lazy(() => import("./FilePane"));

interface Box { left: number; top: number; width: number; height: number }

/** Where each pane and divider goes, in shares of the tab. A flat list keeps a pane's content alive when its neighbours change. */
export function place(node: Node, box: Box = { left: 0, top: 0, width: 1, height: 1 }): {
  panes: { pane: Pane; box: Box }[];
  splits: { split: Split; box: Box }[];
} {
  if (node.type === "pane") return { panes: [{ pane: node, box }], splits: [] };
  const row = node.dir === "row";
  const first = place(node.first, row
    ? { ...box, width: box.width * node.ratio }
    : { ...box, height: box.height * node.ratio });
  const second = place(node.second, row
    ? { ...box, left: box.left + box.width * node.ratio, width: box.width * (1 - node.ratio) }
    : { ...box, top: box.top + box.height * node.ratio, height: box.height * (1 - node.ratio) });
  return {
    panes: [...first.panes, ...second.panes],
    splits: [{ split: node, box }, ...first.splits, ...second.splits],
  };
}

const sessionOf = (view: View, sessions: Session[]) =>
  view.kind === "chat" || view.kind === "terminal" || view.kind === "run"
    ? sessions.find((x) => x.id === (view.kind === "run" ? RUN + view.ref : view.ref)) : undefined;

export function useViewName(space: string, view: View): { name: string; icon: ReactNode } {
  const session = useWork((s) => sessionOf(view, s.sessions));
  return viewName(space, view, session ? [session] : []);
}

export function viewName(space: string, view: View, sessions: Session[]): { name: string; icon: ReactNode } {
  const session = sessionOf(view, sessions);
  switch (view.kind) {
    case "chat":
      return { name: session?.title ?? "Flow", icon: session ? <StateIcon state={session.state} ended={session.ended} /> : <MessageSquare /> };
    case "terminal":
      return { name: session?.title ?? "Terminal", icon: session ? <StateIcon state={session.state} terminal /> : <SquareTerminal /> };
    case "file":
      return { name: fileName(view.ref), icon: <FileText /> };
    case "changes":
      return { name: view.turn?.title ?? "Changes", icon: <GitCompare /> };
    case "run":
      return {
        name: session?.title ?? (view.ref.split("_").slice(2).join("_") || "Run"),
        icon: session ? <StateIcon state={session.state} ended={session.ended} /> : <Workflow />,
      };
    case "workflow":
      return { name: "Workflows", icon: <Workflow /> };
    case "browser":
      return { name: view.ref.replace(/^https?:\/\//, "").replace(/\/$/, "") || "Browser", icon: <AppWindow /> };
    default:
      return { name: placeOf(useData.getState().spaces, space)?.name ?? "New tab", icon: <Columns2 /> };
  }
}

/** What was closed, the last one at the end. */
const closed: { space: string; view: View }[] = [];

/** Open the pane that was closed last and still has something to show. */
export function reopen() {
  for (let last = closed.pop(); last; last = closed.pop()) {
    const { space, view } = last;
    const known = !["chat", "terminal", "run"].includes(view.kind) || sessionOf(view, useWork.getState().sessions);
    if (!placeOf(useData.getState().spaces, space)) continue;
    // A shell that waited at its prompt ended with its pane. A new one takes its place.
    if (!known && view.kind === "terminal") return void openTerminal(space);
    if (!known) continue;
    useLayout.getState().setSpace(space);
    return open(space, view);
  }
}

/** Close a pane. A shell that waits for a command ends; a running program stays in the sidebar. */
export async function shut(space: string, pane: Pane): Promise<boolean> {
  const { view } = pane;
  if (view.kind === "file") {
    const key = keyOf(space, view.ref);
    if (key in useUnsaved.getState()) {
      if (!window.confirm(`Close ${view.ref} without saving?`)) return false;
      setUnsaved(key, null);
    }
  }
  useLayout.getState().edit(space, (desk) => closePane(desk, pane.id));
  if (view.kind !== "start") closed.push({ space, view });
  const session = view.kind === "terminal" && useWork.getState().sessions.find((s) => s.id === view.ref);
  if (session && (session.state === "idle" || session.state === "ended") && !session.agent) {
    void api.closeTerminal(session.id).catch(() => {});
  }
  return true;
}

export const TabPanes = memo(function TabPanes({ tab, space, visible, single }: {
  tab: Tab; space: string; visible: boolean;
  /** Show only the pane in focus, as on a phone. */
  single: boolean;
}) {
  const area = useRef<HTMLDivElement>(null);
  const { edit } = useLayout.getState();
  const placed = place(tab.root);
  const only = single ? tab.focus : tab.zoom;
  const many = placed.panes.length > 1;

  const drag = (item: Split, box: Box) => (event: React.PointerEvent) => {
    event.preventDefault();
    const bounds = area.current!.getBoundingClientRect();
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      const ratio = item.dir === "row"
        ? ((e.clientX - bounds.left) / bounds.width - box.left) / box.width
        : ((e.clientY - bounds.top) / bounds.height - box.top) / box.height;
      edit(space, (desk) => setRatio(desk, item.id, ratio));
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end);
  };

  return (
    <div ref={area} hidden={!visible} className="absolute inset-0">
      {placed.panes.map(({ pane, box }) => {
        const shown = !only || only === pane.id;
        const at = only ? { left: 0, top: 0, width: 1, height: 1 } : box;
        const focused = visible && pane.id === tab.focus;
        return (
          <section
            key={pane.id}
            hidden={!shown}
            data-pane={pane.id}
            data-front={focused || undefined}
            onPointerDownCapture={() => { if (pane.id !== tab.focus) edit(space, (desk) => focusPane(desk, tab.id, pane.id)); }}
            onFocusCapture={() => { if (pane.id !== tab.focus) edit(space, (desk) => focusPane(desk, tab.id, pane.id)); }}
            className={cn("absolute flex flex-col overflow-hidden", !shown && "hidden",
              at.left > 0 && "border-l border-border", at.top > 0 && "border-t border-border")}
            style={{ left: `${at.left * 100}%`, top: `${at.top * 100}%`, width: `${at.width * 100}%`, height: `${at.height * 100}%` }}
          >
            {many && <PaneBar pane={pane} space={space} focused={pane.id === tab.focus} zoomed={!!tab.zoom} single={single} />}
            <div className="min-h-0 flex-1">
              <ErrorBoundary>
                <Suspense fallback={<p role="status" className="p-6 text-body text-muted-foreground">Opening…</p>}>
                  <Content pane={pane} space={space} focused={focused} visible={visible && shown} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </section>
        );
      })}
      {!only && placed.splits.map(({ split: item, box }) => (
        <div
          key={item.id}
          role="separator"
          tabIndex={0}
          aria-label="Resize panes"
          aria-orientation={item.dir === "row" ? "vertical" : "horizontal"}
          aria-valuenow={Math.round(item.ratio * 100)}
          onPointerDown={drag(item, box)}
          onDoubleClick={() => edit(space, (desk) => setRatio(desk, item.id, 0.5))}
          onKeyDown={(e) => {
            const step = { ArrowLeft: -0.05, ArrowUp: -0.05, ArrowRight: 0.05, ArrowDown: 0.05 }[e.key];
            if (step) { e.preventDefault(); edit(space, (desk) => setRatio(desk, item.id, item.ratio + step)); }
          }}
          className={cn("absolute z-[2] touch-none transition-colors hover:bg-primary/50 focus-visible:bg-primary focus-visible:outline-none",
            item.dir === "row" ? "w-1.5 -translate-x-1/2 cursor-col-resize" : "h-1.5 -translate-y-1/2 cursor-row-resize")}
          style={item.dir === "row"
            ? { left: `${(box.left + box.width * item.ratio) * 100}%`, top: `${box.top * 100}%`, height: `${box.height * 100}%` }
            : { top: `${(box.top + box.height * item.ratio) * 100}%`, left: `${box.left * 100}%`, width: `${box.width * 100}%` }}
        />
      ))}
    </div>
  );
});

function PaneBar({ pane, space, focused, zoomed, single }: {
  pane: Pane; space: string; focused: boolean; zoomed: boolean; single: boolean;
}) {
  const { name, icon } = useViewName(space, pane.view);
  const { edit } = useLayout.getState();
  return (
    <header className={cn("flex h-7 shrink-0 items-center gap-2 border-b pl-3 pr-0.5 text-label pointer-coarse:h-10 [&>svg]:size-3 [&>svg]:shrink-0",
      "border-border", focused ? "bg-muted/60 text-foreground" : "text-muted-foreground")}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {!single && (
        <IconButton label={zoomed ? "Show all panes" : "Fill the tab"} shortcut="Alt+Z" className="size-6"
          onClick={() => edit(space, (desk) => toggleZoom(focusPane(desk, desk.active!, pane.id)))}>
          {zoomed ? <Minimize2 className="size-3!" /> : <Maximize2 className="size-3!" />}
        </IconButton>
      )}
      <IconButton label="Close pane" shortcut="Alt+W" className="size-6" onClick={() => void shut(space, pane)}><X className="size-3.5!" /></IconButton>
    </header>
  );
}

const Content = memo(function Content({ pane, space, focused, visible }: {
  pane: Pane; space: string; focused: boolean; visible: boolean;
}) {
  const { view } = pane;
  switch (view.kind) {
    case "chat":
      return <ChatPane key={view.ref} id={view.ref} space={space} pane={pane.id} focused={focused} visible={visible} />;
    case "terminal":
      return <TerminalPane key={view.ref} id={view.ref} space={space} pane={pane.id} focused={focused} />;
    case "file":
      return <FilePane key={view.ref} space={space} path={view.ref} line={view.line} stamp={view.stamp} focused={focused} visible={visible} />;
    case "changes":
      return <ChangesPane space={space} repo={view.turn ? view.turn.repo ?? "" : view.ref} scope={view.scope} path={view.path} stamp={view.stamp} turn={view.turn} visible={visible} />;
    case "run":
      return <RunPane key={view.ref} flowId={view.ref} space={space} focused={focused} visible={visible} />;
    case "workflow":
      return <WorkflowPane space={space} pane={pane.id} focused={focused} />;
    case "browser":
      return <BrowserPane space={space} pane={pane.id} url={view.ref} focused={focused} />;
    default:
      return <Start space={space} pane={pane.id} />;
  }
});

/** What to put in an empty tab or pane. */
export function Start({ space, pane }: { space: string; pane?: string }) {
  const sessions = useWork((s) => s.sessions);
  const where = pane ? { pane } : "tab" as const;
  const at = placeOf(useData((s) => s.spaces), space);
  const recent = sessions
    .filter((s: Session) => s.space === space && !s.archived && s.title !== "New flow")
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
    .slice(0, 6);
  const choice = "flex min-h-10 w-full items-center gap-3 rounded-sm px-3 text-left text-sm transition-colors hover:bg-muted pointer-coarse:min-h-12 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground";
  const hint = "ml-auto font-sans text-label text-muted-foreground pointer-coarse:hidden";
  return (
    <div className="flex h-full overflow-y-auto p-6">
      <div className="m-auto w-full max-w-md">
        <h2 className="font-display text-head">{at?.name ?? "This folder"}</h2>
        {at?.branch && (
          <p className="mt-1 text-label text-muted-foreground">
            {at.branch === at.name ? `A worktree of ${at.space.name}` : at.branch}
          </p>
        )}
        <div className="mt-5 grid gap-px rounded-md border border-border bg-card p-1 shadow-md">
          <button type="button" className={cn(choice, "font-medium [&>svg]:text-primary")} onClick={() => void openChat(space, where)}><MessageSquarePlus />New flow<kbd className={hint}>{keys("Alt+N")}</kbd></button>
          <button type="button" className={choice} onClick={() => void openTerminal(space, where)}><SquareTerminal />Open a terminal<kbd className={hint}>{keys("Mod+J")}</kbd></button>
          <button type="button" className={choice} onClick={() => open(space, { kind: "workflow", ref: "" }, where)}><Workflow />Run a workflow</button>
          <button type="button" className={choice} onClick={() => open(space, { kind: "browser", ref: "" }, where)}><AppWindow />View a local site</button>
          <button type="button" className={choice} onClick={() => showPast(space)}><History />Go on with an earlier conversation</button>
        </div>
        {recent.length > 0 && (
          <>
            <h3 className="mb-1 mt-8 px-3 font-sans text-label font-medium tracking-normal text-muted-foreground">Recent</h3>
            <ul>
              {recent.map((session) => (
                <li key={session.id}>
                  <button type="button" className="flex min-h-8 w-full items-center gap-3 rounded-sm px-3.5 text-left text-body transition-colors hover:bg-muted pointer-coarse:min-h-11"
                    onClick={() => open(space, viewOf(session), where)}>
                    <StateIcon state={session.state} ended={session.ended} terminal={session.kind === "terminal"} /><span className="truncate">{session.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

export function splitHere(space: string, dir: Split["dir"]) {
  useLayout.getState().edit(space, (desk) => {
    const tab = desk.tabs.find((t) => t.id === desk.active);
    return tab ? split(desk, tab.focus, dir, { kind: "start" }) : desk;
  });
}

