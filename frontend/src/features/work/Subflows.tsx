import { memo, useEffect, useMemo, useState } from "react";
import { ChevronRight, CornerLeftUp, GitPullRequest, Square, Waypoints } from "lucide-react";
import { cn } from "@/lib/cn";
import { act, open, showSession, viewOf, workflowOf } from "./actions";
import { api } from "./api";
import { Asks } from "./Asks";
import { panes, useLayout } from "./layout";
import { Row, type Mark } from "./Line";
import { Markdown } from "./Markdown";
import { Requests, useRun } from "./RunThread";
import { Fold, plural } from "./Steps";
import { useWork, watch, type Transcript } from "./store";
import type { ChatDetail, FlowItem, RunItem, Session, UserItem } from "./types";
import { ago, IconButton, labelOf, StateIcon } from "./ui";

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

const MARKS: Record<Session["state"], Mark> = { working: "work", blocked: "ask", failed: "fail", done: "done", idle: "done", ended: "done" };

/** A subflow where the agent started it, and how it is doing now. It has a stream of its own beside the flow. */
export const FlowCard = memo(function FlowCard({ item, space, out, last }: {
  item: FlowItem; space: string;
  /** The first and the last of those that were started together. */
  out: boolean; last: boolean;
}) {
  const session = useWork((s) => s.sessions.find((x) => x.id === item.flow));
  const who = workflowOf(item.harness) ?? item.harness;
  if (!session) {
    return <Row side={{ out, back: last, ends: false }} mark="stop"><p className="truncate py-1 text-body text-muted-foreground">The subflow “{item.title}” was deleted.</p></Row>;
  }
  const going = GOING.includes(session.state);
  const mark = session.state === "idle" && session.ended === "failed" ? "fail" : session.state === "idle" && session.ended === "cancelled" ? "stop" : MARKS[session.state];
  return (
    <Row side={{ out, back: last && !going, ends: last && going }} mark={mark} label={labelOf(session.state === "idle" ? "done" : session.state, session.ended)}
      className={out ? "[--at:52px]" : "[--at:24px]"}>
      <button type="button" onClick={() => beside(space, session)} title="Show this subflow beside"
        className="group/sub -ml-2 flex min-h-12 w-[calc(100%+0.5rem)] items-center gap-3 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted">
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-item font-semibold">{session.title}</span>
            <span className="shrink-0 text-label text-muted-foreground">{who}</span>
          </span>
          {session.line && <span className="block truncate text-body text-muted-foreground">{session.line}</span>}
        </span>
        <span className="shrink-0 text-label tabular-nums text-muted-foreground">{!going && session.updatedAt && ago(session.updatedAt)}</span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </Row>
  );
});

/** How subflows ended, as their agent was told. No person wrote it. */
export const Reported = memo(function Reported({ item }: { item: UserItem }) {
  const flows = item.flows ?? [];
  const text = item.text.replace(/<\/?(?:answer|comment)>/g, "").trim();
  return (
    <Row mark="dot" className="pt-3 [--at:26px] pointer-coarse:[--at:32px]">
      <div className="-mx-1.5"><Fold icon={flows.some((flow) => flow.url) ? <GitPullRequest /> : <Waypoints />} title={<>{flows.map((flow) => flow.title).join(", ")} {flows.some((flow) => !flow.url) && <span className="text-label">reported back</span>}</>}>
        <div className="text-body text-muted-foreground"><Markdown text={text} /></div>
      </Fold></div>
    </Row>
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
  const asks = blocked && !near.includes(blocked.id);
  return (
    <>
      {asks && <Blocked key={blocked.id} session={blocked} focused={focused} />}
      {!shown && !(asks && going.length === 1) && <div className="mb-2 rounded-md bg-field">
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
