import { useState, type FormEvent } from "react";
import { create } from "zustand";
import { toast } from "sonner";
import { CalendarClock, Clock3, MessageSquare, Pause, PencilLine, Play, Repeat, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { act, showSession, workflowOf } from "./actions";
import { api, type NewPlan } from "./api";
import { placeOf, useData } from "./data";
import { useWork } from "./store";
import type { ChatDetail, Every, Planned } from "./types";
import { IconButton, Menu, type MenuItem } from "./ui";

const HOUR = 3600_000;
const EVERY: Record<Every, string> = { hour: "every hour", day: "every day", weekday: "Monday to Friday", week: "every week" };

/** The day `days` from now, at an hour of the clock. */
export function dayAt(days: number, hour: number): Date {
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setHours(hour, 0, 0, 0);
  return at;
}

/** Times a person often means, from now on. */
export function soon(): { label: string; at: number }[] {
  const now = new Date();
  const day = (label: string, days: number, hour: number) => ({ label, at: dayAt(days, hour).getTime() / 1000 });
  return [
    { label: "In an hour", at: (now.getTime() + HOUR) / 1000 },
    ...(now.getHours() < 8 ? [day("This morning", 0, 9)] : []),
    ...(now.getHours() < 18 ? [day("This evening", 0, 19)] : []),
    day("Tomorrow morning", 1, 9),
  ];
}

/** A time the way a person says it: "today at 15:05". */
export function sayWhen(seconds: number): string {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / (24 * HOUR));
  const day = days === 0 ? "today" : days === 1 ? "tomorrow"
    : days > 1 && days < 7 ? at.toLocaleDateString("en", { weekday: "long" })
    : at.toLocaleDateString("en", { day: "numeric", month: "short" });
  return `${day} at ${time}`;
}

/** What a date box holds: the clock here, to the minute. */
export const boxed = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export async function planIt(plan: NewPlan): Promise<boolean> {
  const done = await act(api.plan(plan).then(() => true));
  if (done) toast(`This will be sent ${sayWhen(plan.at)}${plan.every ? `, then ${EVERY[plan.every]}` : ""}`);
  return !!done;
}

interface Asked {
  /** What to send. Without it, `plan` is changed. */
  body?: Omit<NewPlan, "at">;
  plan?: Planned;
  /** It can repeat in the flow it was written in. */
  chat?: string;
  /** New flows can have a worktree of their own. */
  git?: boolean;
  onDone?: () => void;
}
const useDialogs = create<{ asked: Asked | null; listed: boolean }>(() => ({ asked: null, listed: false }));
export const askWhen = (asked: Asked) => useDialogs.setState({ asked });
export const showPlans = () => useDialogs.setState({ listed: true });

/** The clock beside the button that sends. */
export function LaterMenu({ disabled, body, chat, git, onDone, more }: {
  disabled: boolean; body: () => Omit<NewPlan, "at">; chat: string; git: boolean; onDone: () => void;
  /** What else can be done with the message. */
  more: MenuItem[];
}) {
  const send = async (at: number) => { if (await planIt({ ...body(), at })) onDone(); };
  const items = [
    ...soon().map(({ label, at }) => ({ label, hint: sayWhen(at), icon: <Clock3 />, onSelect: () => void send(at) })),
    null,
    { label: "Choose a time or repeat it", icon: <CalendarClock />, onSelect: () => askWhen({ body: body(), chat, git, onDone }) },
    null,
    ...more,
  ];
  return (
    <Menu label="Send later" heading="Send later" align="end" items={items}>
      <IconButton label="Send later" disabled={disabled}><Clock3 /></IconButton>
    </Menu>
  );
}

/** The dialogs about planned messages. One of each serves the whole page. */
export function LaterDialogs() {
  const { asked, listed } = useDialogs();
  return (
    <>
      <Dialog open={listed} onOpenChange={(next) => useDialogs.setState({ listed: next })}>
        <DialogContent className="max-w-2xl"><Plans /></DialogContent>
      </Dialog>
      <Dialog open={!!asked} onOpenChange={(next) => !next && useDialogs.setState({ asked: null })}>
        <DialogContent>{asked && <When {...asked} onClose={() => useDialogs.setState({ asked: null })} />}</DialogContent>
      </Dialog>
    </>
  );
}

function When({ body, plan, chat, git, onDone, onClose }: Asked & { onClose: () => void }) {
  const [text, setText] = useState(body?.message.text ?? plan?.text ?? "");
  const [at, setAt] = useState(boxed(plan ? new Date(plan.at * 1000) : dayAt(1, 9)));
  const [every, setEvery] = useState<Every | "">(plan?.every ?? "");
  const [fresh, setFresh] = useState(true);
  const [apart, setApart] = useState(!!body?.apart);
  const [busy, setBusy] = useState(false);
  const opens = body ? !!every && fresh : false;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const time = { at: new Date(at).getTime() / 1000, every: every || null };
    setBusy(true);
    const done = body
      ? await planIt({ ...body, ...time, message: { ...body.message, text: text.trim() }, chat: opens || body.apart ? undefined : chat, apart: (opens || !!body.apart) && apart })
      : await act(api.changePlan(plan!.id, { ...time, text: text.trim() }).then(() => true));
    setBusy(false);
    if (!done) return;
    onDone?.();
    onClose();
  };
  const field = "grid min-w-0 gap-1.5 text-body";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{body ? "Send later" : "Change this message"}</DialogTitle>
        <DialogDescription>The computer has to be on, with Atelier running. What it missed is sent once it is back.</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={(e) => void submit(e)}>
        <label className={field}>Message
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4}
            className="max-h-60 w-full resize-y rounded-sm border border-border-strong bg-background px-3 py-2 text-sm outline-none focus-visible:border-primary" />
        </label>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-4">
          <label className={field}>When
            <Input type="datetime-local" value={at} min={every ? undefined : boxed(new Date())} required onChange={(e) => setAt(e.target.value)} />
          </label>
          <label className={field}>Repeat
            <select value={every} onChange={(e) => setEvery(e.target.value as Every | "")}
              className="h-9 rounded-sm border border-border-strong bg-background px-2 text-sm outline-none focus-visible:border-primary pointer-coarse:h-11">
              <option value="">Only once</option>
              {(Object.keys(EVERY) as Every[]).map((key) => <option key={key} value={key}>{EVERY[key][0].toUpperCase() + EVERY[key].slice(1)}</option>)}
            </select>
          </label>
        </div>
        {body && every && (
          <fieldset className="grid gap-1 text-body">
            <legend className="mb-1.5">Where</legend>
            <label className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-11"><input type="radio" name="where" checked={fresh} onChange={() => setFresh(true)} /> In a new flow each time</label>
            {!body.apart && <label className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-11"><input type="radio" name="where" checked={!fresh} onChange={() => setFresh(false)} /> In this flow, which remembers the last times</label>}
          </fieldset>
        )}
        {opens && git && !body?.harness.startsWith("workflow:") && (
          <label className="flex min-h-7 items-center gap-2 text-body pointer-coarse:min-h-11"><input type="checkbox" checked={apart} onChange={(e) => setApart(e.target.checked)} /> Each in its own worktree</label>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !at}>{body ? "Plan it" : "Save"}</Button>
        </DialogFooter>
      </form>
    </>
  );
}

function PlanActions({ plan }: { plan: Planned }) {
  return (
    <>
      <IconButton label="Send now" onClick={() => void act(api.sendPlan(plan.id))}><Zap /></IconButton>
      {plan.every && (
        <IconButton label={plan.on ? "Pause" : "Go on"} onClick={() => void act(api.changePlan(plan.id, { on: !plan.on }))}>{plan.on ? <Pause /> : <Play />}</IconButton>
      )}
      <IconButton label="Change" onClick={() => askWhen({ plan })}><PencilLine /></IconButton>
      <IconButton label="Remove" onClick={() => void act(api.forgetPlan(plan.id))}><X /></IconButton>
    </>
  );
}

const timeOf = (plan: Planned) => (!plan.on ? (plan.every ? "Paused" : "Not sent") : `${sayWhen(plan.at)}${plan.every ? `, ${EVERY[plan.every]}` : ""}`);

/** What will be sent to a flow later. */
export function PlannedHere({ chat }: { chat: ChatDetail }) {
  const all = useWork((s) => s.plans);
  const plans = all.filter((plan) => plan.chat === chat.id);
  if (!plans.length) return null;
  return (
    <div className="mb-2 rounded-sm border border-border bg-card/60 p-1">
      {plans.map((plan) => (
        <div key={plan.id} className="flex min-h-8 items-center gap-1 pl-2 text-body">
          <Clock3 className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col pl-1 lg:flex-row lg:items-center lg:gap-2">
            <span className="min-w-0 flex-1 truncate">{plan.text || "Another run"}</span>
            <span className={cn("shrink-0 text-label", plan.error ? "text-destructive" : "text-muted-foreground")} title={plan.error ?? undefined}>{plan.error && plan.on ? "Failed. Next: " : ""}{timeOf(plan)}</span>
          </span>
          <PlanActions plan={plan} />
        </div>
      ))}
    </div>
  );
}

function Plans() {
  const plans = useWork((s) => s.plans);
  const sessions = useWork((s) => s.sessions);
  const spaces = useData((s) => s.spaces);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Planned messages</DialogTitle>
        <DialogDescription>Write a message in any flow, then press the clock beside the button that sends it.</DialogDescription>
      </DialogHeader>
      {!plans.length && <p className="text-body text-muted-foreground">Nothing is planned.</p>}
      <ul className="-mx-2 grid gap-1">
        {plans.map((plan) => {
          const flow = sessions.find((s) => s.id === (plan.chat ?? plan.flow));
          const place = placeOf(spaces, plan.space);
          return (
            <li key={plan.id} className="flex flex-wrap items-center gap-x-1 gap-y-0.5 rounded-sm px-2 py-1.5 hover:bg-muted/60">
              <div className="min-w-0 flex-1 basis-60">
                <p className={cn("truncate text-sm", !plan.on && "text-muted-foreground")}>{plan.text || workflowOf(plan.harness) || "Another run"}</p>
                <p className="flex flex-wrap items-center gap-x-2 text-label text-muted-foreground">
                  <span className="inline-flex items-center gap-1">{plan.every ? <Repeat className="size-3" /> : <Clock3 className="size-3" />}{timeOf(plan)}</span>
                  <span>{plan.chat ? `in “${flow?.title ?? "a flow"}”` : `${workflowOf(plan.harness) ?? plan.harness} in ${place?.name ?? plan.space}${plan.apart ? ", own worktree" : ""}`}</span>
                </p>
                {plan.error && <p className="text-label text-destructive">{plan.error}</p>}
              </div>
              <span className="flex">
                {flow && (
                  <IconButton label={plan.chat ? "Show the flow" : "Show the last one"} onClick={() => { useDialogs.setState({ listed: false }); showSession(flow); }}><MessageSquare /></IconButton>
                )}
                <PlanActions plan={plan} />
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export const CONTINUE = "Continue where you stopped.";

/** What to do when an agent's subscription is used up: go on by itself once it can. */
export function GoOn({ chat, resets }: { chat: string; resets: number | null }) {
  const planned = useWork((s) => s.plans.some((plan) => plan.chat === chat && plan.text === CONTINUE));
  if (planned) return null;
  const body = { chat, message: { text: CONTINUE }, harness: "", space: "", level: "ask" as const };
  // A minute more, because clocks differ.
  const at = Math.max((resets ?? 0) + 60, Date.now() / 1000 + 5);
  return (
    <button type="button" className="mt-1.5 flex items-center gap-1.5 rounded-sm text-primary hover:underline"
      onClick={() => (resets ? void planIt({ ...body, at }) : askWhen({ body, chat }))}>
      <Clock3 className="size-3.5" /> {resets ? `Continue by itself ${sayWhen(at)}` : "Continue at a later time"}
    </button>
  );
}
