import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, ChevronRight, ListTodo, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { act, agentToUse, newChat, open, setDraft, useDraft, workflowOf } from "./actions";
import { api } from "./api";
import { Composer, Queue } from "./Composer";
import { placeOf, useData } from "./data";
import { Follow, useSeen } from "./follow";
import { FIX } from "./RunPane";
import { Requests } from "./RunThread";
import { Plan, StepBody } from "./Steps";
import { useWork, watch, type Transcript as Conversation } from "./store";
import { Transcript } from "./Transcript";
import type { AskItem, ChatDetail, Item, PlanItem, RunItem, ToolItem } from "./types";
import { Clock } from "./ui";
import { About } from "./WorkflowForm";

export function ChatPane({ id, space, pane, focused, visible }: {
  id: string; space: string; pane: string; focused: boolean; visible: boolean;
}) {
  useEffect(() => watch(id), [id]);
  const chat = useWork((s) => s.chats[id]) as Conversation<ChatDetail> | undefined;
  const session = useWork((s) => s.sessions.find((x) => x.id === id));
  const link = useWork((s) => s.link);
  useSeen(id, visible);

  if (chat) return <Chat key={id} items={chat.items} detail={chat.detail} space={space} focused={focused} />;
  if (link === "open" && !session) return <Gone id={id} space={space} pane={pane} />;
  return <p role="status" className="p-6 text-body text-muted-foreground">Opening the chat…</p>;
}

/** A chat that was deleted, or closed with the server before its first message. What was being written is still here. */
function Gone({ id, space, pane }: { id: string; space: string; pane: string }) {
  const draft = useDraft(id);
  const again = async () => {
    const chat = await newChat(space);
    if (!chat) return;
    setDraft(chat.id, draft);
    setDraft(id, null);
    open(space, { kind: "chat", ref: chat.id }, { pane });
  };
  return (
    <div className="flex flex-col items-start gap-3 p-6 text-body">
      <p role="status" className="text-muted-foreground">
        This chat is closed.{draft.text && " The message you were writing is still here:"}
      </p>
      {draft.text && <p className="max-h-60 max-w-2xl overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted px-3.5 py-2.5 text-sm">{draft.text}</p>}
      <Button type="button" size="sm" variant="outline" onClick={() => void again()}>
        {draft.text ? "Put it in a new chat" : "New chat"}
      </Button>
    </div>
  );
}

function Chat({ items, detail, space, focused }: {
  items: Item[]; detail: ChatDetail; space: string; focused: boolean;
}) {
  const place = placeOf(useData((s) => s.spaces), space);
  const working = detail.state === "working" || detail.state === "blocked";
  const fresh = items.length === 0;
  const workflow = workflowOf(detail.harness);

  const turn = useMemo(() => {
    let from = items.length - 1;
    while (from > 0 && items[from].kind !== "user") from -= 1;
    return items.slice(Math.max(0, from));
  }, [items]);
  const plan = working ? turn.find((item): item is PlanItem => item.kind === "plan") : undefined;
  const asks = turn.filter((item): item is AskItem => item.kind === "ask" && item.answer === null);
  const run = useMemo(() => items.filter((item): item is RunItem => item.kind === "run").pop(), [items]);
  const waits = asks.length > 0 || detail.state === "blocked";

  const composer = (
    <>
      {asks.length > 0 && <Ask key={asks[0].id} ask={asks[0]} more={asks.length - 1} items={turn} session={detail.id} focused={focused} />}
      {plan && !asks.length && <PinnedPlan plan={plan} />}
      {run && working && <Requests flow={run.flow} focused={focused} />}
      {run && !working && (run.status === "failed" || run.status === "crashed") && <Failed run={run} chat={detail} />}
      <Queue chat={detail} />
      <Composer chat={detail} fresh={fresh} focused={focused && !waits} />
    </>
  );

  if (fresh) {
    return (
      <div className="flex h-full flex-col overflow-y-auto p-4">
        <div className="mx-auto my-auto w-full max-w-2xl pb-[8vh]">
          {workflow ? <About name={workflow} space={space} /> : (
            <h2 className="mb-4 text-center font-display text-head">
              What should change in {place?.space.name ?? "this folder"}?
            </h2>
          )}
          {composer}
        </div>
      </div>
    );
  }

  return (
    <Follow footer={composer} reset={turn[0]?.kind === "user" ? turn[0].id : undefined}>
      <Transcript items={items} session={detail.id} space={space} working={working} pinned={plan?.id} />
      {detail.state === "working" && (
        <p role="status" className="mt-3 flex items-center gap-2 text-body text-muted-foreground">
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-primary" />
          {detail.connecting ? `Starting ${detail.harness}…` : <Clock since={turn[0]?.at} label="Working" />}
        </p>
      )}
    </Follow>
  );
}

/** Where to go after a run that failed, until another run answers. */
function Failed({ run, chat }: { run: RunItem; chat: ChatDetail }) {
  const [busy, setBusy] = useState(false);
  const go = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await act(work());
    setBusy(false);
  };
  const fix = async () => {
    if (workflowOf(chat.harness)) await api.changeChat(chat.id, { harness: await agentToUse() });
    setDraft(chat.id, { text: FIX });
  };
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-sm border border-border bg-card/60 py-1.5 pl-3 pr-1.5 text-body">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{run.name} did not finish.</span>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void go(fix)}><Bot className="size-3.5" /> Fix with an agent</Button>
      <Button type="button" size="sm" variant="outline" title="Keeps the steps that are done" disabled={busy} onClick={() => void go(() => api.continueRun(chat.id))}>
        <RotateCcw className="size-3.5" /> Continue
      </Button>
    </div>
  );
}

function PinnedPlan({ plan }: { plan: PlanItem }) {
  const [opened, setOpened] = useState(false);
  const done = plan.entries.filter((entry) => entry.status === "completed").length;
  const now = plan.entries.find((entry) => entry.status === "in_progress");
  return (
    <div className="mb-2 rounded-sm border border-border bg-card/60">
      <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}
        className="flex min-h-9 w-full items-center gap-2 px-3 text-left text-body">
        <ListTodo className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 tabular-nums text-muted-foreground">{done} of {plan.entries.length}</span>
        <span className="min-w-0 flex-1 truncate">{now?.text ?? "Plan"}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", opened && "rotate-90")} />
      </button>
      {opened && <div className="max-h-60 overflow-y-auto border-t border-border p-3"><Plan item={plan} /></div>}
    </div>
  );
}

const ORDER = { allow_once: 0, allow_always: 1, reject_once: 2, reject_always: 3 };

/** The agent waits for permission. Number keys answer while the message box is empty. */
function Ask({ ask, more, items, session, focused }: {
  ask: AskItem; more: number; items: Item[]; session: string; focused: boolean;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState(false);
  const tool = items.find((item): item is ToolItem => item.kind === "tool" && item.id === ask.call);
  // Agents that put the whole command in the title do not send it again.
  const command = tool?.command ?? (ask.toolKind === "execute" ? ask.title : undefined);
  const options = [...ask.options].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  useEffect(() => { if (focused) card.current?.focus({ preventScroll: true }); }, [focused]);
  const answer = async (option: string) => {
    setSent(true);
    if (!(await act(api.answer(session, ask.id, option).then(() => true)))) setSent(false);
  };
  return (
    <div
      ref={card}
      tabIndex={-1}
      role="group"
      aria-label={`The agent asks: ${ask.title}`}
      onKeyDown={(e) => {
        const option = options[Number(e.key) - 1];
        if (option && !e.metaKey && !e.ctrlKey && !e.altKey && !sent) { e.preventDefault(); void answer(option.id); }
      }}
      className="mb-2 rounded-md border border-warning bg-card p-3 outline-none"
    >
      <p className="mb-2 break-words text-sm font-medium">
        {command ? "Run this command?" : tool?.patch ? "Make this edit?" : ask.title}
      </p>
      {(command || tool?.patch || tool?.text) && (
        <StepBody step={{ title: ask.title, ...tool, command }} />
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {options.map((option, index) => (
          <Button key={option.id} type="button" size="sm" disabled={sent}
            variant={index === 0 ? "default" : "outline"}
            className="h-auto min-h-9 whitespace-normal py-1.5 text-left font-sans text-body normal-case tracking-normal pointer-coarse:min-h-11"
            onClick={() => void answer(option.id)}>
            <kbd aria-hidden className="text-micro opacity-70">{index + 1}</kbd>
            {option.name}
          </Button>
        ))}
      </div>
      {more > 0 && <p className="mt-2 text-label text-muted-foreground">{more} more after this one.</p>}
    </div>
  );
}

