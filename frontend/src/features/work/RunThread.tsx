import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ChevronRight, Circle, CircleAlert, CircleCheck, CircleSlash, CircleX, LoaderCircle, MessageSquareQuote, PanelRightOpen,
  ShieldCheck, ShieldX, Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { act, open, openFile, openWorkflow, recipeOf } from "./actions";
import { api } from "./api";
import { Row, type Line, type Mark } from "./Line";
import { CopyIcon, Markdown } from "./Markdown";
import type { InputRequest } from "./runs";
import { blocks, Fold, Output, plural, StepBody, Steps } from "./Steps";
import { RUN, useWork, watch, type Transcript } from "./store";
import type { Item, RequestItem, RunDetail, RunEndItem, RunItem, RunStatus, StepItem, WorkflowItem } from "./types";
import { Clock, IconButton, isTouch, isWriting, took, useStray } from "./ui";

const STATES: Record<StepItem["state"], { label: string; icon: typeof Circle; tone: string; mark: Mark }> = {
  pending: { label: "Not started", icon: Circle, tone: "text-muted-foreground/40", mark: "wait" },
  running: { label: "Running", icon: LoaderCircle, tone: "text-flow animate-spin [animation-duration:1.6s]", mark: "work" },
  completed: { label: "Done", icon: CircleCheck, tone: "text-ok", mark: "done" },
  failed: { label: "Failed", icon: CircleX, tone: "text-destructive", mark: "fail" },
  stopped: { label: "Stopped", icon: CircleSlash, tone: "text-muted-foreground", mark: "stop" },
  skipped: { label: "Skipped", icon: CircleSlash, tone: "text-muted-foreground/60", mark: "wait" },
  cancelled: { label: "Did not run", icon: CircleSlash, tone: "text-muted-foreground/60", mark: "wait" },
};

/** Who or what does a step, in the words of the page. */
export function doneBy(tool: string): string {
  const known = { "tool:bash": "command", "tool:hitl": "you", "tool:conduit": "workflow" }[tool];
  return known ?? tool.replace(/^(harness|tool):/, "").replace(/:/g, " ");
}

/** One line on what a step did, for when it is folded. */
export function gist(step: StepItem, inside: Item[]): string {
  if (step.state !== "completed" && step.reason) return step.reason;
  const last = inside.filter((i) => i.kind === "assistant" || i.kind === "gate" || i.kind === "tool").pop();
  const lines = (text = "") => text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (last?.kind === "gate") return last.answer;
  if (last?.kind === "assistant") return (lines(last.text)[0] ?? "").replace(/^[#>*\-\s]+|[*`]/g, "");
  if (last?.kind === "tool" && !step.tool.startsWith("harness:")) return lines(last.text).pop() ?? "";
  return step.about;
}

/** A run's own conversation, followed while it shows. */
export function useRun(flow: string): Transcript<RunDetail> | undefined {
  const id = RUN + flow;
  useEffect(() => watch(id), [id]);
  return useWork((s) => s.chats[id]) as Transcript<RunDetail> | undefined;
}

const waits = (step: StepItem) => step.state === "pending" || step.state === "skipped" || step.state === "cancelled";

/** What a run did, step by step. `whole` when nothing else comes before and after it on the line. */
export const Thread = memo(function Thread({ items, going, space, whole }: { items: Item[]; going: boolean; space: string; whole?: boolean }) {
  const groups = useMemo(() => {
    const found = new Map<string | null, Item[]>();
    for (const item of items) {
      const key = item.step ?? null;
      if (!found.has(key)) found.set(key, []);
      found.get(key)!.push(item);
    }
    return found;
  }, [items]);
  const steps = (groups.get(null) ?? []).filter((item): item is StepItem => item.kind === "step");
  // The step that was just done stays open until the next one begins.
  const latest = going && !steps.some((step) => step.state === "running") ? steps.filter((step) => step.at).pop()?.id : undefined;
  return (
    <ol aria-label="Steps">
      {steps.map((step, index) => (
        <StepRow key={step.id} step={step} groups={groups} latest={step.id === latest} space={space}
          // The colour goes as far as the work has come. After a run that is over the talk goes on.
          line={waits(step) && (going || whole) ? "wait" : (going || whole) && steps.slice(index + 1).every(waits) && index < steps.length - 1 ? "half" : "full"} />
      ))}
    </ol>
  );
});

function StepRow({ step, groups, latest, space, line }: {
  step: StepItem; groups: Map<string | null, Item[]>; latest: boolean; space: string;
  /** Its piece of the flow. A step inside another has none. */
  line?: Line;
}) {
  const all = groups.get(step.id) ?? [];
  const inside = all.filter((item) => item.kind !== "request");
  const [chosen, setChosen] = useState<boolean>();
  const { label, icon: Icon, tone, mark } = inside.length < all.length
    ? { label: "Needs you", icon: CircleAlert, tone: "text-warning", mark: "ask" as const } : STATES[step.state];
  const more = inside.length > 0 || !!step.prompt;
  const opened = more && (chosen ?? (latest || step.state === "running" || step.state === "failed"));
  const agent = step.tool.startsWith("harness:");
  const body = (
    <>
      <button type="button" aria-expanded={more ? opened : undefined} disabled={!more} onClick={() => setChosen(!opened)}
        className={cn("flex min-w-0 items-center gap-2 rounded-sm text-left enabled:hover:bg-muted pointer-coarse:min-h-11",
          line ? "-mx-2 min-h-11 w-[calc(100%+1rem)] px-2 text-item" : "min-h-8 w-full px-1.5 text-body", waits(step) && "text-muted-foreground")}>
        {!line && <Icon role="img" aria-label={label} className={cn("size-3.5 shrink-0", tone)} />}
        <span className={cn("max-w-[45%] shrink-0 truncate", line && "font-semibold")}>{step.name}</span>
        {(step.of > 1 || step.round > 1) && (
          <span className="shrink-0 text-label tabular-nums text-muted-foreground">{step.round}{step.of > 1 && ` of ${step.of}`}</span>
        )}
        <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">
          {opened ? "" : gist(step, inside)}
        </span>
        <span className="shrink-0 text-label text-muted-foreground max-sm:hidden">{doneBy(step.tool)}</span>
        <span className="min-w-8 shrink-0 text-right text-label tabular-nums text-muted-foreground">
          {step.state === "running" ? <Clock since={step.at} /> : step.seconds !== null && took(step.seconds)}
        </span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", opened && "rotate-90", !more && "invisible")} />
      </button>
      {opened && (
        <div className={line ? "pb-3" : "mb-2 ml-3 border-l border-border pl-3.5"}>
          {step.prompt && (
            <Fold icon={<MessageSquareQuote />} title="What it was asked">
              <div className="text-body text-muted-foreground"><Markdown text={step.prompt} space={space} /></div>
            </Fold>
          )}
          {step.reason && step.state !== "completed" && <p className="px-1.5 py-1 text-body text-muted-foreground">{step.reason}</p>}
          <Inside items={inside} groups={groups} agent={agent} live={step.state === "running"} space={space} />
        </div>
      )}
    </>
  );
  return line ? <Row as="li" mark={mark} label={label} line={line} className="[--at:22px]">{body}</Row> : <li>{body}</li>;
}

function Inside({ items, groups, agent, live, space }: {
  items: Item[]; groups: Map<string | null, Item[]>; agent: boolean; live: boolean; space: string;
}) {
  const all = useMemo(() => blocks(items), [items]);
  return all.map((block, index) => {
    if (block.kind === "steps") {
      if (agent) return <Steps key={block.id} steps={block.steps} live={live && index === all.length - 1} />;
      return block.steps.map((step) => step.kind === "tool" && (
        <div key={step.id} className="py-1">
          <StepBody step={step} />
          {!!step.exitCode && <p className="mt-1 text-label text-destructive">It ended with code {step.exitCode}.</p>}
        </div>
      ));
    }
    const { item } = block;
    switch (item.kind) {
      case "assistant":
        return <div key={item.id} className="my-2.5 text-read leading-relaxed"><Markdown text={item.text} space={space} /></div>;
      case "notice":
        return (
          <p key={item.id} role={item.tone === "error" ? "alert" : undefined}
            className={cn("my-2 whitespace-pre-wrap break-words px-1.5 text-body", item.tone === "error" ? "text-destructive" : "text-muted-foreground")}>
            {item.text}
          </p>
        );
      case "gate":
        return (
          <div key={item.id} className="py-1 text-sm">
            <Markdown text={item.prompt} space={space} />
            <p className="mt-1.5 flex items-start gap-2 whitespace-pre-wrap break-words text-body">
              {item.allowed ? <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-ok" /> : <ShieldX className="mt-0.5 size-3.5 shrink-0 text-destructive" />}
              {item.answer}
            </p>
          </div>
        );
      case "step":
        return <ol key={item.id}><StepRow step={item} groups={groups} latest={false} space={space} /></ol>;
      default:
        return null;
    }
  });
}

/** What the last steps gave: the run's answer. */
export function Results({ results, space }: { results: RunEndItem["results"]; space: string }) {
  return results.map((result) => (
    <section key={result.task} aria-label={`Result of ${result.task}`} className="group/result mt-3 text-read leading-relaxed">
      {results.length > 1 && <h4 className="mb-1 font-sans text-label text-muted-foreground">{result.task}</h4>}
      {result.code ? <Output>{result.text}</Output> : <Markdown text={result.text} space={space} />}
      <div className="-ml-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/result:opacity-100 pointer-coarse:opacity-100">
        <CopyIcon text={result.text} label="Copy the result" />
      </div>
    </section>
  ));
}

const ENDED: Partial<Record<RunStatus, string>> = {
  failed: "failed", crashed: "was cut off", stopped: "was stopped",
};

/** A workflow's answer in a chat: its steps while they matter, then the result. */
export const RunCard = memo(function RunCard({ item, space, last }: {
  item: RunItem; space: string;
  /** The chat's newest run, so its steps are worth showing. */
  last: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const live = last || item.status === "running";
  if (item.continued) {
    return <Row mark="stop" className="py-2 [--at:19px]"><p className="text-body text-muted-foreground">{item.name} {ENDED[item.status] ?? "stopped"}, and went on below.</p></Row>;
  }
  return (
    <>
      <Row className="pt-2"><div className="flex min-h-8 items-center gap-2 text-body text-muted-foreground">
        <Workflow className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{item.name}{item.status === "stopped" && item.text ? `: ${item.text}` : ` ${ENDED[item.status] ?? ""}`}</span>
        {!live && (
          <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}
            className="shrink-0 rounded-sm px-1.5 py-1 hover:bg-muted hover:text-foreground">{opened ? "Hide steps" : "Steps"}</button>
        )}
        <span className="flex-1" />
        <IconButton label="Show this run beside" onClick={() => open(space, { kind: "run", ref: item.flow }, "row")}><PanelRightOpen /></IconButton>
      </div></Row>
      {(live || opened) && <Followed flow={item.flow} space={space} />}
      {!live && !opened && item.text && item.status !== "stopped" && (
        <Row mark="fail" className="py-1 [--at:16px]"><pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words text-body text-destructive">{item.text}</pre></Row>
      )}
      {!!item.results?.length && <Row className="pb-2"><Results results={item.results} space={space} /></Row>}
    </>
  );
});

/** A workflow that an agent wrote in the conversation. */
export function Saved({ item }: { item: WorkflowItem }) {
  return (
    <div role="group" aria-label={`Workflow ${item.name}`} className="my-3 rounded-md border border-border bg-card px-3.5 py-3">
      <p className="flex min-w-0 items-center gap-2 text-body">
        <Workflow className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{item.name}</span>
        <span className="shrink-0 text-label tabular-nums text-muted-foreground">{plural(item.steps, "step")}</span>
      </p>
      <p className="mt-1 text-body text-muted-foreground">{item.text}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => void openWorkflow(item.space, item.name, "row")}>Run it…</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => openFile(item.space, recipeOf(item.name))}>Open the file</Button>
      </div>
    </div>
  );
}

function Followed({ flow, space }: { flow: string; space: string }) {
  const run = useRun(flow);
  const gone = useWork((s) => s.gone.includes(RUN + flow));
  if (gone) return <Row><p className="text-body text-muted-foreground">The record of this run was deleted.</p></Row>;
  if (!run) return <Row><p role="status" className="text-body text-muted-foreground">Reading the steps…</p></Row>;
  return <Thread items={run.items} going={run.detail.status === "running"} space={space} />;
}

/** What a run waits for, above the place to write. */
export function Requests({ flow, focused, from }: { flow: string; focused: boolean; from?: string }) {
  const items = useWork((s) => s.chats[RUN + flow]?.items);
  const asked = items?.filter((item): item is RequestItem => item.kind === "request") ?? [];
  if (!asked.length) return null;
  return (
    <>
      <Request key={asked[0].id} request={asked[0].request} focused={focused} from={from} />
      {asked.length > 1 && <p className="mb-2 text-label text-muted-foreground">{plural(asked.length - 1, "more question")} after this one.</p>}
    </>
  );
}

/** Answers that are not sent yet, by question, for when its pane is closed or drawn again. */
const given = new Map<string, Record<string, string>>();

/** What answers a question stays in view when the question is long. */
const under = "sticky -bottom-4 -mx-4 -mb-4 bg-ask px-4 pb-4 pt-1";

function Request({ request, focused, from }: { request: InputRequest; focused: boolean; from?: string }) {
  const card = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const { approval, kind, fields } = request;
  const yesNo = approval && fields.length > 0;
  const stray = useStray();
  useEffect(() => {
    if (!focused || isWriting()) return;
    ((isTouch() ? null : card.current?.querySelector<HTMLElement>("textarea, input")) ?? card.current)?.focus({ preventScroll: true });
  }, [focused]);
  const send = async (body: Parameters<typeof api.answerRun>[2]) => {
    setBusy(true);
    // The card goes when the server says the question is answered.
    if (await act(api.answerRun(request.flowId, request.requestId, body).then(() => true))) given.delete(request.requestId);
    else setBusy(false);
  };
  const decide = (answer: "yes" | "no") => void send({ answers: { [fields[0].name]: answer } });
  const read = (form: HTMLFormElement) => Object.fromEntries(new FormData(form)) as Record<string, string>;
  const was = given.get(request.requestId);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = read(event.currentTarget);
    void send(kind === "question" ? { answer: values.answer } : { answers: values });
  };
  return (
    // Its step, above, is where the colour stops. What a subflow asks has none there.
    <Row mark="ask" line={from ? "half" : "wait"} className="flex min-h-0 pb-2 [--at:26px]"><form ref={card} tabIndex={-1} onSubmit={submit} aria-label={`${request.task} needs you`} onChange={(e) => given.set(request.requestId, read(e.currentTarget))}
      onKeyDown={(e) => {
        const answer = ({ 1: "yes", 2: "no" } as const)[e.key as "1" | "2"];
        if (yesNo && answer && !busy && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); decide(answer); }
      }}
      className="grid max-h-[50vh] min-w-0 flex-1 gap-3 overflow-y-auto rounded-md bg-ask p-4 outline-none">
      <p className="truncate text-body font-semibold">{from && `${from}: `}{request.task} needs you</p>
      <div className="text-item"><Markdown text={request.prompt} /></div>
      {yesNo ? (
        <div className={under}>
          {fields[0].description && <p className="mb-2 max-h-40 overflow-y-auto text-body">{fields[0].description.replace(/ \[y or yes.*\]$/, "")}</p>}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => { if (!stray()) decide("yes"); }}><kbd aria-hidden className="text-micro opacity-70">1</kbd> Approve</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => decide("no")}><kbd aria-hidden className="text-micro opacity-70">2</kbd> Reject</Button>
          </div>
        </div>
      ) : (
        <>
          {kind === "question" ? (
            <textarea name="answer" defaultValue={was?.answer} required rows={3} aria-label="Answer" placeholder="Your answer"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !isTouch() && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
              }}
              className="resize-y rounded-sm border border-border-strong bg-background p-2 text-sm outline-none focus:border-primary" />
          ) : fields.map((field) => (
            <label key={field.name} className="grid gap-1 text-body">
              {field.name}
              {field.description && <span className="text-label text-muted-foreground">{field.description}</span>}
              <Input name={field.name} defaultValue={was?.[field.name]} />
            </label>
          ))}
          <div className={under}><Button type="submit" size="sm" disabled={busy}>{busy ? "Sending…" : "Send"}</Button></div>
        </>
      )}
    </form></Row>
  );
}
