import { memo, useEffect, useMemo, useState } from "react";
import { ChevronRight, CornerLeftUp, GitPullRequest, Square, Waypoints } from "lucide-react";
import { cn } from "@/lib/cn";
import { act, open, showSession, viewOf, workflowOf } from "./actions";
import { api } from "./api";
import { Asks } from "./Asks";
import { panes, useLayout } from "./layout";
import { Markdown } from "./Markdown";
import { Requests, useRun } from "./RunThread";
import { Fold, plural } from "./Steps";
import { useWork, watch, type Transcript } from "./store";
import type { ChatDetail, FlowItem, RunItem, Session, UserItem } from "./types";
import { IconButton, StateIcon } from "./ui";

const GOING = ["working", "blocked"];

/** A flow's own subflows, the first started first. */
export function useSubflows(id: string): Session[] {
  const sessions = useWork((s) => s.sessions);
  return useMemo(
    () => sessions.filter((s) => s.parent === id && !s.archived).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)),
    [sessions, id],
  );
}

const beside = (space: string, session: Session) =>
  void showSession(session, session.space === space ? "row" : "tab");

/** A subflow where the agent started it, and how it is doing now. */
export const FlowCard = memo(function FlowCard({ item, space }: { item: FlowItem; space: string }) {
  const session = useWork((s) => s.sessions.find((x) => x.id === item.flow));
  const who = workflowOf(item.harness) ?? item.harness;
  if (!session) {
    return <p className="my-1.5 truncate px-1.5 text-body text-muted-foreground">The subflow “{item.title}” was deleted.</p>;
  }
  return (
    <button type="button" onClick={() => beside(space, session)} title="Show this subflow beside"
      className="my-1.5 flex min-h-11 w-full items-center gap-2.5 rounded-md border border-border bg-card px-3 py-1.5 text-left text-body transition-colors hover:border-border-strong hover:bg-muted">
      <StateIcon state={session.state === "idle" && (session.ended ?? "end_turn") === "end_turn" ? "done" : session.state} ended={session.ended} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate">{session.title}</span>
          <span className="shrink-0 text-label text-muted-foreground">{who}</span>
        </span>
        {session.line && <span className="block truncate text-label text-muted-foreground">{session.line}</span>}
      </span>
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
});

/** How subflows ended, as their agent was told. No person wrote it. */
export const Reported = memo(function Reported({ item }: { item: UserItem }) {
  const flows = item.flows ?? [];
  const text = item.text.replace(/<\/?(?:answer|comment)>/g, "").trim();
  return (
    <div className="mt-4">
      <Fold icon={flows.some((flow) => flow.url) ? <GitPullRequest /> : <Waypoints />} title={<>{flows.map((flow) => flow.title).join(", ")} {flows.some((flow) => !flow.url) && <span className="text-label">reported back</span>}</>}>
        <div className="text-body text-muted-foreground"><Markdown text={text} /></div>
      </Fold>
    </div>
  );
});

/** Above the message box: the subflows that work now, and what they ask the person. */
export function AtWork({ id, space, focused, shown }: {
  id: string; space: string; focused: boolean;
  /** The flow itself shows how they are doing. */
  shown?: boolean;
}) {
  const going = useSubflows(id).filter((s) => GOING.includes(s.state));
  const [opened, setOpened] = useState(false);
  // One that shows next to this flow asks there.
  const near = useLayout((s) => {
    const desk = s.desks[space];
    const tab = desk?.tabs.find((t) => t.id === desk.active);
    return tab ? panes(tab.root).map((pane) => ("ref" in pane.view ? pane.view.ref : "")).join() : "";
  });
  if (!going.length) return null;
  const blocked = going.find((s) => s.state === "blocked");
  const [only] = going;
  return (
    <>
      {blocked && !near.includes(blocked.id) && <Blocked key={blocked.id} session={blocked} focused={focused} />}
      {!shown && <div className="mb-2 rounded-md border border-border bg-card">
        <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}
          className="flex min-h-9 w-full items-center gap-2 px-3 text-left text-body pointer-coarse:min-h-11">
          <StateIcon state={blocked ? "blocked" : "working"} />
          <span className="min-w-0 flex-1 truncate">
            {going.length === 1 ? only.title : plural(going.length, "subflow")}
            <span className="text-muted-foreground"> {!blocked ? "at work" : going.length === 1 ? "needs you" : "at work, and one needs you"}</span>
          </span>
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", opened && "rotate-90")} />
        </button>
        {opened && (
          <ul className="max-h-60 overflow-y-auto border-t border-border p-1">
            {going.map((session) => (
              <li key={session.id} className="flex items-center">
                <button type="button" onClick={() => beside(space, session)}
                  className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-11">
                  <StateIcon state={session.state} />
                  <span className="max-w-[60%] shrink-0 truncate">{session.title}</span>
                  <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{session.line}</span>
                </button>
                <IconButton label={`Stop ${session.title}`} onClick={() => void act(api.stop(session.id))}><Square className="size-3! fill-current" /></IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>}
    </>
  );
}

/** What a subflow asks, so it can be answered without going there. */
function Blocked({ session, focused }: { session: Session; focused: boolean }) {
  useEffect(() => watch(session.id), [session.id]);
  const chat = useWork((s) => s.chats[session.id]) as Transcript<ChatDetail> | undefined;
  const run = chat?.items.filter((item): item is RunItem => item.kind === "run").pop();
  if (!chat) return null;
  if (run?.status === "running" && !chat.detail.held) return <RunAsks flow={run.flow} focused={focused} from={session.title} />;
  return <Asks chat={chat.detail} items={chat.items} focused={focused} from={session.title} />;
}

function RunAsks(asks: { flow: string; focused: boolean; from: string }) {
  useRun(asks.flow);
  return <Requests {...asks} />;
}

/** The way back from a subflow to the flow it belongs to. */
export function Parent({ id, space }: { id: string; space: string }) {
  const parent = useWork((s) => s.sessions.find((x) => x.id === id));
  if (!parent) return null;
  return (
    <button type="button" onClick={() => open(parent.space, viewOf(parent))} title={parent.space === space ? undefined : parent.space}
      className="flex min-h-8 w-full shrink-0 items-center gap-2 border-b border-border px-4 text-left text-label text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
      <CornerLeftUp className="size-3.5 shrink-0" /><span className="truncate">{parent.title}</span>
    </button>
  );
}
