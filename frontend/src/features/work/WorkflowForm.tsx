import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown, List, ShieldQuestion, Workflow } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { act, chooseWorkflow, dropUnused, homeOf, openNamed, setDraft, spaceName, WORKFLOW, workflowOf, type Draft } from "./actions";
import { api, reason } from "./api";
import { Choice } from "./Begin";
import { useData } from "./data";
import { doneBy } from "./RunThread";
import type { ChatDetail, WorkflowInfo } from "./types";
import { isTouch } from "./ui";

/** What a workflow is, before its first run. */
export function About({ chat, pane, folder }: {
  chat: ChatDetail; pane: string;
  /** Where it runs. */
  folder: ReactNode;
}) {
  const name = workflowOf(chat.harness)!, home = homeOf(chat.harness);
  const info = useData((s) => s.workflows[home ?? chat.space])?.find((one) => one.name === name);
  const here = useData((s) => s.workflows[chat.space]) ?? [];
  const [all, setAll] = useState(false);
  const long = (info?.description?.length ?? 0) > 280;
  return (
    <div className="mb-5">
      <h2 className="font-display text-head">
        Run <Choice name={name} title="Choose another workflow" label="Workflow" heading="Which workflow?" items={[
          ...here.filter((one) => !one.error).map((one) => ({
            label: one.name, hint: one.description?.split("\n")[0], icon: <Workflow />, checked: !home && one.name === name,
            onSelect: () => void act(api.changeChat(chat.id, { harness: WORKFLOW + one.name })),
          })), null, { label: "All workflows", hint: "Also those of your other folders", icon: <List />, onSelect: () => { chooseWorkflow(chat.space, { pane }); dropUnused(chat); } },
        ]} /> in <span className="whitespace-nowrap">{folder}</span>
      </h2>
      {home && <p className="mt-1 text-label text-muted-foreground">The workflow is from {spaceName(home)}</p>}
      {info?.description && <p className={cn("mt-1.5 whitespace-pre-wrap text-body text-muted-foreground", long && !all && "line-clamp-3")}>{info.description}</p>}
      {long && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="text-label text-primary hover:underline pointer-coarse:min-h-10">{all ? "Show less" : "Show all of it"}</button>}
      {/* On a phone the inputs come first. */}
      {!!info?.steps?.length && <details open={!isTouch()} className="mt-3">
        <summary className="w-fit cursor-pointer text-label text-muted-foreground pointer-coarse:py-2">{info.steps.length} {info.steps.length === 1 ? "step" : "steps"}</summary>
        <ol aria-label="Steps" className="mt-1 max-h-[34vh] overflow-y-auto border-l border-border pl-3">
          {info.steps.map((step) => (
            <li key={step.name} className="flex min-h-7 items-baseline gap-2 text-body">
              <span className="max-w-[45%] shrink-0 truncate">{step.name}</span>
              <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{step.about}</span>
              <span className="shrink-0 text-label text-muted-foreground">{doneBy(step.tool)}</span>
            </li>
          ))}
        </ol>
      </details>}
    </div>
  );
}

/** Inputs without a default that still have no value. */
export function missing(info: WorkflowInfo | undefined, draft: Draft): string[] {
  return (info?.inputs ?? []).filter((input) =>
    input.default === null && !(input.name === info!.main ? draft.text : draft.inputs?.[input.name])?.trim(),
  ).map((input) => input.name);
}

/** The inputs beside the message, with `all` also those that have a default. */
export function Fields({ info, draft, chat, all, first, onSubmit }: {
  info: WorkflowInfo; draft: Draft; chat: string; all: boolean;
  /** Before the first run, where people learn what each one is for. */
  first: boolean;
  onSubmit: () => void;
}) {
  const id = useId();
  const shown = (info.inputs ?? []).filter((input) =>
    input.name !== info.main && (all || input.default === null || draft.inputs?.[input.name]));
  if (!shown.length) return null;
  return (
    <div className={cn("border-border px-3.5", first ? "border-t py-2.5" : "border-b py-1.5", first && !info.main && "border-t-0")}>
      {shown.map((input) => (
        <div key={input.name} className={cn("flex text-body", first ? "gap-x-4 gap-y-1 py-1.5 max-sm:flex-col" : "items-baseline gap-3 py-0.5")}>
          {first ? (
            <div className="shrink-0 px-0.5 [overflow-wrap:anywhere] sm:w-52 sm:pt-1">
              <label htmlFor={`${id}-${input.name}`}>{input.name}</label>
              <p id={`${id}-${input.name}-about`} className="text-label text-muted-foreground">{input.about}</p>
            </div>
          ) : <label htmlFor={`${id}-${input.name}`} title={input.about} className="w-28 shrink-0 truncate text-muted-foreground">{input.name}</label>}
          <textarea id={`${id}-${input.name}`} rows={1} value={draft.inputs?.[input.name] ?? ""} placeholder={input.default || input.about} title={input.about} aria-describedby={first ? `${id}-${input.name}-about` : undefined}
            onChange={(e) => setDraft(chat, { inputs: { ...draft.inputs, [input.name]: e.target.value } })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !isTouch() && !e.nativeEvent.isComposing) { e.preventDefault(); onSubmit(); }
            }}
            className={cn("field-sizing-content max-h-40 min-h-7 min-w-0 flex-1 resize-none rounded-sm text-sm outline-none pointer-coarse:min-h-10",
              first ? "self-start border border-border bg-card px-2.5 py-1.5 focus:border-flow max-sm:w-full" : "bg-transparent px-1.5 py-1 focus:bg-muted")} />
        </div>
      ))}
      {first && shown.some((input) => input.default) && <p className="px-0.5 pt-1 text-label text-muted-foreground">What you leave empty gets the value shown.</p>}
    </div>
  );
}

interface Review { effects: string[]; digest: string; file: string }

/** What the workflow that answers may do here, read again whenever its files may have changed. */
export function useReview({ space, harness, state }: ChatDetail) {
  const stamp = useData((s) => s.stamp);
  const [read, setRead] = useState<{ harness: string; review?: Review; error?: string }>();
  useEffect(() => {
    const name = workflowOf(harness);
    if (!name || !harness) return;
    let active = true;
    api.reviewWorkflow(space, name, homeOf(harness)).then(
      (review) => active && setRead({ harness, review }),
      (caught) => active && setRead({ harness, error: reason(caught) }),
    );
    return () => { active = false; };
  }, [space, harness, stamp, state]);
  return read?.harness === harness ? read : undefined;
}

export function Effects({ review, space }: { review: Review; space: string }) {
  return (
    <div className="grid gap-2 text-label text-muted-foreground [overflow-wrap:anywhere]">
      {review.effects.map((line, index) => <p key={index} className="whitespace-pre-wrap font-mono">{line}</p>)}
      {review.effects.some((line) => / · harness:\S+ · full\b/.test(line)) && <p>Agents with full access do everything without a question.</p>}
      {review.effects.some((line) => line.includes("harness:")) && <p>Agents send data to your provider and use your quota.</p>}
      {review.file.startsWith(`${space}/`)
        ? <button type="button" className="justify-self-start text-primary hover:underline" onClick={() => openNamed(space, review.file)}>Open {review.file.slice(space.length + 1)}</button>
        : <p>From {review.file}</p>}
    </div>
  );
}

export function EffectsMenu({ review, space, className }: { review: Review; space: string; className: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={className}><ShieldQuestion /><span className="truncate">What it may do</span><ChevronDown /></button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="What it may do" className="max-h-80 w-96 max-w-[calc(100vw-2rem)] overflow-y-auto">
        <Effects review={review} space={space} />
      </PopoverContent>
    </Popover>
  );
}
