import { useEffect, useId, useState } from "react";
import { ChevronDown, ShieldQuestion } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { openNamed, setDraft, type Draft } from "./actions";
import { api, reason } from "./api";
import { useData } from "./data";
import { doneBy } from "./RunThread";
import type { WorkflowInfo } from "./types";
import { isTouch } from "./ui";

const useInfo = (space: string, name: string) => useData((s) => s.workflows[space])?.find((w) => w.name === name);

/** What a workflow is, before its first run. */
export function About({ name, space }: { name: string; space: string }) {
  const info = useInfo(space, name);
  const [all, setAll] = useState(false);
  const long = (info?.description?.length ?? 0) > 280;
  return (
    <div className="mb-5">
      <h2 className="font-display text-head">{name}</h2>
      {info?.description && <p className={cn("mt-1 whitespace-pre-wrap text-body text-muted-foreground", long && !all && "line-clamp-3")}>{info.description}</p>}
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

/** The inputs beside the message. Those with a default show only when asked for. */
export function Fields({ info, draft, chat, all, onSubmit }: {
  info: WorkflowInfo; draft: Draft; chat: string; all: boolean; onSubmit: () => void;
}) {
  const id = useId();
  const shown = (info.inputs ?? []).filter((input) =>
    input.name !== info.main && (all || input.default === null || draft.inputs?.[input.name]));
  if (!shown.length) return null;
  return (
    <div className="border-b border-border px-3.5 py-1.5">
      {shown.map((input) => (
        <div key={input.name} className="flex items-baseline gap-3 py-0.5 text-body">
          <label htmlFor={`${id}-${input.name}`} title={input.about} className="w-28 shrink-0 truncate text-muted-foreground">{input.name}</label>
          <textarea id={`${id}-${input.name}`} rows={1} value={draft.inputs?.[input.name] ?? ""} placeholder={input.default || input.about} title={input.about}
            onChange={(e) => setDraft(chat, { inputs: { ...draft.inputs, [input.name]: e.target.value } })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !isTouch() && !e.nativeEvent.isComposing) { e.preventDefault(); onSubmit(); }
            }}
            className="field-sizing-content max-h-40 min-h-7 min-w-0 flex-1 resize-none rounded-sm bg-transparent px-1.5 py-1 text-sm outline-none focus:bg-muted pointer-coarse:min-h-10" />
        </div>
      ))}
    </div>
  );
}

interface Review { effects: string[]; digest: string; file: string }

/** What a workflow may do here, read again whenever its files may have changed. */
export function useReview(space: string, name: string | undefined, state: string) {
  const stamp = useData((s) => s.stamp);
  const [read, setRead] = useState<{ name: string; review?: Review; error?: string }>();
  useEffect(() => {
    if (!name) return;
    let active = true;
    api.reviewWorkflow(space, name).then(
      (review) => active && setRead({ name, review }),
      (caught) => active && setRead({ name, error: reason(caught) }),
    );
    return () => { active = false; };
  }, [space, name, stamp, state]);
  return read?.name === name ? read : undefined;
}

export function Effects({ review, space }: { review: Review; space: string }) {
  return (
    <div className="grid gap-2 text-label text-muted-foreground [overflow-wrap:anywhere]">
      {review.effects.map((line, index) => <p key={index} className="whitespace-pre-wrap font-mono">{line}</p>)}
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
