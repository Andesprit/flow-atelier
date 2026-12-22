import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, ChevronDown, ChevronRight, Folder, FolderGit2, ListTodo, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { act, addDraft, agentToUse, archive, newChat, open, openLoose, setDraft, startIn, useDraft, usePrefs, workflowOf } from "./actions";
import { api } from "./api";
import { Asks, waiting } from "./Asks";
import { Composer, LEVEL_NAMES, Queue } from "./Composer";
import { placeOf, useData } from "./data";
import { FindBar } from "./Find";
import { Follow, useSeen } from "./follow";
import { Row } from "./Line";
import { PlannedHere } from "./Later";
import { Quote } from "./Quote";
import { RequestStrip, useRequest } from "./Request";
import { FIX } from "./RunPane";
import { Requests } from "./RunThread";
import { Plan } from "./Steps";
import { useWork, watch, type Transcript as Conversation } from "./store";
import { Snoozed } from "./Snooze";
import { AtWork, Parent, useSubflows } from "./Subflows";
import { Transcript } from "./Transcript";
import type { ChatDetail, Level, PlanItem, RunItem } from "./types";
import { Clock, Menu, STATES, type MenuItem } from "./ui";
import { About } from "./WorkflowForm";

export function ChatPane({ id, space, pane, focused, visible }: {
  id: string; space: string; pane: string; focused: boolean; visible: boolean;
}) {
  useEffect(() => watch(id), [id]);
  const chat = useWork((s) => s.chats[id]) as Conversation<ChatDetail> | undefined;
  const session = useWork((s) => s.sessions.find((x) => x.id === id));
  const listed = useWork((s) => s.listed);
  useSeen(id, visible);

  // It can move to another folder.
  if (chat) return <Chat key={id} chat={chat} space={session?.space ?? space} focused={focused} visible={visible} />;
  if (listed && !session) return <Gone id={id} space={space} pane={pane} />;
  return <p role="status" className="p-6 text-body text-muted-foreground">Opening the flow…</p>;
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
        This flow is closed.{draft.text && " The message you were writing is still here:"}
      </p>
      {draft.text && <p className="max-h-60 max-w-2xl overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted px-3.5 py-2.5 text-sm">{draft.text}</p>}
      <Button type="button" size="sm" variant="outline" onClick={() => void again()}>
        {draft.text ? "Put it in a new flow" : "New flow"}
      </Button>
    </div>
  );
}

function Chat({ chat: { items, detail, earlier, before }, space, focused, visible }: {
  chat: Conversation<ChatDetail>; space: string; focused: boolean; visible: boolean;
}) {
  const place = placeOf(useData((s) => s.spaces), space);
  const working = detail.state === "working" || detail.state === "blocked";
  const fresh = items.length === 0;
  const helped = useSubflows(detail.id).some((flow) => flow.state === "working" || flow.state === "blocked");
  const workflow = workflowOf(detail.harness);

  const turn = useMemo(() => {
    let from = items.length - 1;
    while (from > 0 && items[from].kind !== "user") from -= 1;
    return items.slice(Math.max(0, from));
  }, [items]);
  const plan = working ? turn.find((item): item is PlanItem => item.kind === "plan") : undefined;
  const asks = waiting(turn);
  // The person's last message brings the end into view. A subflow's report does not.
  const said = items.filter((item) => item.kind === "user" && !item.flows).pop()?.id;
  const run = useMemo(() => items.filter((item): item is RunItem => item.kind === "run").pop(), [items]);
  const ended = items[items.length - 1];
  const waits = asks.length > 0 || detail.state === "blocked";
  const talk = useRef<HTMLDivElement>(null);
  // The branch that others go into has no pull request of its own.
  const { request, read } = useRequest(space, "", visible && !workflow && !!place?.space.git && !["main", "master"].includes(place.branch ?? "main"));

  const composer = (
    <>
      <Asks chat={detail} items={turn} focused={focused} />
      {plan && !asks.length && <PinnedPlan plan={plan} />}
      {run && working && <Requests flow={run.flow} focused={focused} />}
      <AtWork id={detail.id} space={space} focused={focused && !waits} shown={turn.some((item) => item.kind === "flow" && !!item.group)} />
      {detail.level === "plan" && !working && !workflow && ended?.kind === "turn_end" && ended.reason === "end_turn" && !detail.queue.length && <GoAhead chat={detail} />}
      {run && !working && (run.status === "failed" || run.status === "crashed") && <Failed run={run} chat={detail} />}
      {(request?.state === "OPEN" || (request?.state === "MERGED" && !working && !detail.archived)) && (
        <RequestStrip request={request} space={space} repo="" className="mb-2 rounded-md border border-border bg-card py-1 pl-3 pr-1" onChange={read}
          minds={detail.minds === request.number} onMinds={(minds) => void act(api.changeChat(detail.id, { minds }))}
          onDone={() => void archive([detail], true)}
          onFix={working ? undefined : (text) => api.sendMessage(detail.id, { text })} />
      )}
      <Queue chat={detail} />
      <PlannedHere chat={detail} />
      <Composer chat={detail} fresh={fresh} focused={focused && !waits} visible={visible} />
    </>
  );

  if (fresh) {
    return (
      <div className="flex h-full flex-col overflow-y-auto">
        {detail.parent && <Parent id={detail.parent} space={space} />}
        <div className="mx-auto my-auto w-full max-w-2xl p-4 pb-[8vh]">
          {workflow ? <About name={workflow} space={space} /> : (
            <h2 className="mb-5 text-center font-display text-head">
              {place?.name === "No project" ? <>What do you need? <FolderMenu chat={detail} name={place.name} /></> : (
                <>What should change in <span className="whitespace-nowrap"><FolderMenu chat={detail} name={place?.name ?? "this folder"} />?</span></>
              )}
            </h2>
          )}
          {composer}
        </div>
      </div>
    );
  }

  return (
    <Follow footer={composer} reset={said} header={<>
      {detail.parent ? <Parent id={detail.parent} space={space} /> : <Snoozed session={detail} />}
      <FindBar flow={detail.id} visible={visible} />
    </>}>
      <div ref={talk} data-flow={detail.id}><Transcript items={items} earlier={earlier} before={before} session={detail.id} parent={detail.parent ?? undefined} space={space} working={working} over={!working && !helped} pinned={plan?.id} /></div>
      <Quote area={talk} session={detail.id} />
      {/* Not the clock, or a screen reader would read out every second. */}
      <p role="status" className="sr-only">{STATES[detail.state === "idle" ? "done" : detail.state].label}</p>
      {detail.state === "working" ? (
        <Row mark="work" line="half" className="flex-1 pb-8 pt-2 [--at:22px]">
          <p className="text-read font-medium leading-7">{detail.stopping ? "Stopping…" : detail.connecting ? `Starting ${detail.harness}…` : <Clock since={turn[0]?.at} label="Working" />}</p>
        </Row>
      // The line goes on down to what is asked, below.
      ) : detail.state === "blocked" || helped ? <Row line={run?.status === "running" ? "wait" : "full"} className="min-h-6 flex-1" /> : <div className="min-h-8" />}
    </Follow>
  );
}

/** The folder a new flow works in, while that can still change. */
function FolderMenu({ chat, name }: { chat: ChatDetail; name: string }) {
  const spaces = useData((s) => s.spaces) ?? [];
  if (chat.parent) return name;
  const loose: MenuItem[] = spaces.some((space) => space.name === "No project") ? []
    : [{ label: "No project", hint: "A folder of its own, for anything else", icon: <Folder />, onSelect: () => void openLoose(chat) }];
  return (
    <Menu label="Folder" heading="Which folder is it about?" items={[...spaces.flatMap((space) => [
      { path: space.path, label: space.name, icon: <Folder /> },
      ...space.worktrees.map((tree) => ({ path: tree.path, label: tree.branch ?? tree.name, hint: `A worktree of ${space.name}`, icon: <FolderGit2 /> })),
    ]).map(({ path, ...item }) => ({ ...item, checked: path === chat.space, onSelect: () => { if (path !== chat.space) void startIn(path, chat); } })), ...loose]}>
      <button type="button" title="Choose another folder" className="inline-flex max-w-full items-baseline gap-1 rounded-sm underline decoration-border-strong decoration-1 underline-offset-4 hover:decoration-primary">
        {name}<ChevronDown className="size-4 self-center text-muted-foreground" />
      </button>
    </Menu>
  );
}

/** Let an agent that may only plan do what it proposed. */
function GoAhead({ chat }: { chat: ChatDetail }) {
  const [busy, setBusy] = useState(false);
  const go = async (level: Level) => {
    setBusy(true);
    usePrefs.setState({ level });
    await act(api.changeChat(chat.id, { level }).then(() => api.sendMessage(chat.id, { text: "Go ahead with this plan." })));
    setBusy(false);
  };
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-card py-1.5 pl-3 pr-1.5 text-body">
      <span className="basis-full text-muted-foreground sm:flex-1 sm:basis-auto">Go ahead with this plan?</span>
      {(["ask", "edits", "full"] as const).map((level) => (
        <Button key={level} type="button" size="sm" variant="outline" title={LEVEL_NAMES[level].hint} disabled={busy} onClick={() => void go(level)} className="max-sm:flex-1">
          {LEVEL_NAMES[level].name}
        </Button>
      ))}
    </div>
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
    addDraft(chat.id, { text: FIX });
  };
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card py-1.5 pl-3 pr-1.5 text-body">
      <span className="min-w-0 basis-full truncate text-muted-foreground sm:flex-1 sm:basis-auto">{run.name} did not finish.</span>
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
    <div className="mb-2 rounded-md border border-border bg-card">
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
