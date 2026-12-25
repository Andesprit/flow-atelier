import { useEffect, useState } from "react";
import { Check, ChevronRight, FolderDown, GitCompareArrows, Plus, Scale, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { act, bring, deleteFlows, open, showSession, useBrought, usePrefs } from "./actions";
import { api } from "./api";
import { Markdown } from "./Markdown";
import { plural } from "./Steps";
import { useWork, watch, type Transcript } from "./store";
import type { ChatDetail, FlowItem, Harness, Session, TurnEndItem } from "./types";
import { ago, Clock, Counts, Menu, StateIcon, took, type MenuItem } from "./ui";

const COMPARE = `Compare what these agents did with my request. Read each subflow with read_flow, and look at its changes with git in its folder. Say which one is best and why, what another one did better, and what is wrong or missing. Do not change any files.`;

const over = (session: Session) => session.state !== "working" && session.state !== "blocked";

/** What several agents made of the same message, one after the other, to choose from. */
export function Tries({ items, chat, space, busy }: {
  items: FlowItem[]; chat: string; space: string;
  /** This flow's own agent works, so it cannot compare them now. */
  busy: boolean;
}) {
  const sessions = useWork((s) => s.sessions);
  const flows = items.flatMap((item) => sessions.find((s) => s.id === item.flow) ?? []);
  if (!flows.length) return <p className="my-3 px-1.5 text-body text-muted-foreground">The answers of {items.length} agents were deleted.</p>;
  const names = items.map((item) => item.title).join(", ");
  const clear = async () => {
    if (!window.confirm(`Delete the ${flows.length} answers and their worktrees? What you did not bring here or commit is lost.`)) return;
    await deleteFlows(flows, true);
  };
  return (
    <section aria-label={`Answers of ${names}`} className="mt-5">
      <div className="grid grid-cols-1 gap-2">
        {flows.map((flow) => <Try key={flow.id} session={flow} space={space} />)}
      </div>
      {flows.every(over) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {flows.length > 1 && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void act(api.sendMessage(chat, { text: COMPARE }))}>
              <Scale className="size-3.5" /> Let the agent compare them
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={() => void clear()}><Trash2 className="size-3.5" /> Delete them</Button>
        </div>
      )}
    </section>
  );
}

function Try({ session, space }: { session: Session; space: string }) {
  useEffect(() => watch(session.id), [session.id]);
  const chat = useWork((s) => s.chats[session.id]) as Transcript<ChatDetail> | undefined;
  const [all, setAll] = useState(false);
  const items = chat?.items ?? [];
  const ends = items.filter((item): item is TurnEndItem => item.kind === "turn_end");
  const last = ends[ends.length - 1];
  const said = items.filter((item) => item.kind === "assistant" && !item.within).pop();
  const text = over(session) && said?.kind === "assistant" ? said.text : "";
  const files = last?.files ?? [];
  const apart = session.space !== space;
  const brought = useBrought((s) => s[session.space]);
  const review = () => {
    const [first] = ends;
    // After a second turn the folder itself says best what changed.
    if (ends.length > 1 || !first.before || !first.after) return open(session.space, { kind: "changes", ref: "", scope: "branch", stamp: Date.now() });
    open(space, {
      kind: "changes", ref: `turn:${first.before}`, stamp: Date.now(),
      turn: { before: first.before, after: first.after, files, title: `Changes by ${session.title}` },
    }, "row");
  };
  const sum = (of: "added" | "removed") => files.reduce((total, file) => total + (file[of] ?? 0), 0);
  return (
    <article className="overflow-hidden rounded-md border border-border bg-card">
      <button type="button" onClick={() => void showSession(session, apart ? "tab" : "row")} title="Show the whole conversation"
        className="flex min-h-10 w-full items-center gap-2.5 px-3 text-left text-body hover:bg-muted pointer-coarse:min-h-11">
        <StateIcon state={session.state === "idle" && (session.ended ?? "end_turn") === "end_turn" ? "done" : session.state} ended={session.ended} />
        <span className="min-w-0 truncate font-medium">{session.title}</span>
        <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{!over(session) && session.line}</span>
        <span className="shrink-0 text-label tabular-nums text-muted-foreground">
          {!over(session) ? <Clock since={items[0]?.at} /> : last && took(last.seconds)}
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {(text || files.length > 0 || session.state === "failed") && over(session) && (
        <div className="border-t border-border px-3 pb-2 pt-2.5">
          <div className={cn("relative text-sm leading-relaxed", !all && "max-h-40 overflow-hidden")}
            ref={(box) => { if (box && !all && box.scrollHeight <= box.clientHeight + 24) setAll(true); }}>
            {text ? <Markdown text={text} space={session.space} /> : <p className="text-muted-foreground">{session.line || "It said nothing."}</p>}
            {!all && <span aria-hidden className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-card" />}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1 text-body">
            {!all && <button type="button" onClick={() => setAll(true)} className="min-h-7 rounded-sm px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:min-h-11">Show all</button>}
            {files.length > 0 && (
              <button type="button" onClick={review} className="inline-flex min-h-7 items-center gap-1.5 rounded-sm px-1.5 text-primary hover:bg-muted pointer-coarse:min-h-11">
                <GitCompareArrows className="size-3.5" /> {plural(files.length, "file")} <Counts added={sum("added")} removed={sum("removed")} />
              </button>
            )}
            {apart && files.length > 0 && (
              <button type="button" onClick={() => void bring(space, session.space)} title="Put its changes in this folder's files. Nothing is committed."
                className="inline-flex min-h-7 items-center gap-1.5 rounded-sm px-1.5 text-primary hover:bg-muted pointer-coarse:min-h-11">
                {brought ? <><Check className="size-3.5" /> Brought here{ago(brought) === "now" ? "" : ` ${ago(brought)} ago`}</> : <><FolderDown className="size-3.5" /> Bring its changes here</>}
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

/** An agent that gets the message too. */
export interface Other { harness: string; label: string; picked: [string, string][] }

/** Choose who else gets the first message of a flow: another model of its agent, or another agent. */
export function Others({ chat, agents, chosen, onChange, apart, className }: {
  chat: ChatDetail; agents: Harness[]; chosen: Other[]; onChange: (chosen: Other[]) => void;
  /** Each one gets its own worktree. */
  apart: boolean;
  className: string;
}) {
  const model = chat.options.find((option) => option.category === "model");
  const kept = chat.options.filter((option) => option !== model).map((option): [string, string] => [option.id, option.current]);
  const item = (other: Other, hint?: string): MenuItem => {
    const same = (one: Other) => one.harness === other.harness && one.label === other.label;
    const checked = chosen.some(same);
    return {
      label: other.label, hint, checked, stay: true, disabled: !checked && chosen.length >= 5,
      onSelect: () => onChange(checked ? chosen.filter((one) => !same(one)) : [...chosen, other]),
    };
  };
  const models = (model?.choices ?? []).filter((choice) => choice.value !== model!.current).map((choice) =>
    item({ harness: chat.harness!, label: choice.name, picked: [...kept, [model!.id, choice.value]] }, chat.harness));
  const others = agents.filter((agent) => agent.available && agent.id !== chat.harness).map((agent) =>
    item({ harness: agent.id, label: agent.id, picked: Object.entries(usePrefs.getState().picked[agent.id] ?? {}) }));
  if (!models.length && !others.length) return null;
  return (
    <Menu label="Ask another agent too" heading={apart ? "Also ask, each in its own worktree" : "Also ask"}
      items={[...models, ...(models.length && others.length ? [null] : []), ...others]}>
      <button type="button" title="Give this message to several agents and compare what they do" className={cn(className, chosen.length > 0 && "text-foreground")}>
        <Plus /><span className="truncate">{chosen.length ? chosen.map((other) => other.label).join(", ") : "Agent"}</span>
      </button>
    </Menu>
  );
}
