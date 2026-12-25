import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Trash2, X } from "lucide-react";
import type { Conduit, ConduitTask, InputSpec } from "@/types/conduit";
import { hintStr, slugifyTaskName } from "@/types/conduit";
import { formatDependency, parseDependency, withoutCondition } from "@/utils/conditions";
import { inputRef } from "@/utils/input-ref";
import { cn } from "@/lib/cn";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { TOOL_META, toolLabel } from "@/constants/tools";
import { StepMark } from "@/features/flow/FlowMap";
import { IconButton } from "@/features/work/ui";
import { CHECK, CHOICE, Field, TEXT } from "@/components/ui/field";
import { KINDS, type EdgeKind } from "./menus";
import { NewInput } from "./NewInput";

interface Props {
  task: ConduitTask;
  conduit: Conduit;
  conduits: Conduit[];
  onUpdateTask: (name: string, partial: Partial<ConduitTask>) => void;
  conduitInputs: Record<string, string | InputSpec>;
  onAddInput: (name: string, hint: string) => void;
  onDelete?: () => void;
  onClose?: () => void;
}

const CODE = "font-mono text-label";
/** What the step is made of, by what does it. */
const BODY: Record<string, { label: string; placeholder: string }> = {
  "tool:bash": { label: "Command", placeholder: "npm test" },
  "tool:hitl": { label: "Question", placeholder: "Is it ready to ship?" },
};
const PROMPT = { label: "What the agent does", placeholder: "Read the changes and write a short note about them" };

export function Inspector({ task, conduit, conduits, onUpdateTask, conduitInputs, onAddInput, onDelete, onClose }: Props) {
  const [draft, setDraft] = useState(task);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setDraft(task), [task]);

  const commit = (patch: Partial<ConduitTask>) => {
    setDraft({ ...draft, ...patch });
    onUpdateTask(task.name, patch);
  };

  const isFlow = draft.tool === "tool:conduit";
  const isGate = draft.tool === "tool:hitl";
  const inputs = draft.inputs ?? {};
  const setInput = (key: string, value: string) => commit({ inputs: { ...inputs, [key]: value } });
  const dropInput = (key: string) => {
    const { [key]: _, ...rest } = inputs;
    commit({ inputs: Object.keys(rest).length === 0 ? undefined : rest });
  };

  const insert = (name: string) => {
    setPicking(false);
    const box = textRef.current;
    const start = box?.selectionStart ?? draft.task.length, end = box?.selectionEnd ?? start;
    const ref = inputRef(draft.tool, name, draft.task.slice(0, start));
    commit({ task: draft.task.slice(0, start) + ref + draft.task.slice(end) });
    setTimeout(() => {
      if (!box) return;
      box.selectionStart = box.selectionEnd = start + ref.length;
      box.focus();
    }, 0);
  };

  const body = BODY[draft.tool] ?? PROMPT;
  const called = isFlow && !draft.tasks ? conduits.find((c) => c.name === draft.task) : undefined;

  return (
    <div data-testid="designer-inspector">
      <header className={cn("flex items-center gap-2.5 border-b border-border py-3 pl-5", onClose ? "pr-3" : "pr-12")}>
        <StepMark tool={draft.tool} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-item font-semibold leading-tight">{draft.description || draft.name}</h2>
          <p className="truncate text-label leading-tight text-muted-foreground">{toolLabel(draft.tool)}</p>
        </div>
        {onDelete && <IconButton label="Delete this step" onClick={onDelete}><Trash2 /></IconButton>}
        {onClose && <IconButton label="Close" onClick={onClose}><X /></IconButton>}
      </header>

      <div className="grid gap-4 border-b border-border px-5 pt-3 pb-5">
        <Field label="Name">
          <Input value={draft.name} onChange={(e) => {
            const name = slugifyTaskName(e.target.value);
            setDraft({ ...draft, name });
            if (name) onUpdateTask(task.name, { name });
          }} />
        </Field>
        <Field label="Description">
          <Input value={draft.description} placeholder="In a few words" onChange={(e) => commit({ description: e.target.value })} />
        </Field>

        {isFlow ? (draft.tasks ? (
          <Field label="Steps inside" plain hint={<>Change them in the workflow file. For one run, <code className={CODE}>--agent {draft.name}.TASK=HARNESS</code> gives a step to another agent.</>}>
            <ol className="grid gap-1.5 rounded-md bg-field p-3">
              {draft.tasks.map((child) => (
                <li key={child.name} className="truncate text-body leading-tight">{child.name} <span className="text-label text-muted-foreground">{toolLabel(child.tool)}</span></li>
              ))}
            </ol>
          </Field>
        ) : (
          <Field label="Workflow to run" hint={called?.description}>
            <select value={draft.task} onChange={(e) => commit({ task: e.target.value })} className={CHOICE}>
              <option value="">Choose one</option>
              {draft.task && !called && <option value={draft.task}>{draft.task}</option>}
              {conduits.filter((c) => c.name !== conduit.name || c.name === draft.task).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
          </Field>
        )) : (
          <Field label={body.label} end={
            <Popover open={picking} onOpenChange={setPicking}>
              <PopoverTrigger asChild>
                <button type="button" className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-label text-primary transition-colors hover:bg-muted">Insert an input<ChevronDown className="size-3.5" aria-hidden /></button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-56 p-1">
                {Object.entries(conduitInputs).map(([name, hint]) => (
                  <button key={name} type="button" aria-label={name} onClick={() => insert(name)} className="block w-full rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:bg-muted pointer-coarse:min-h-11">
                    <span className="block truncate text-body leading-tight">{name}</span>
                    {hintStr(hint) && <span className="block truncate text-label leading-tight text-muted-foreground">{hintStr(hint)}</span>}
                  </button>
                ))}
                <button type="button" onClick={() => { setPicking(false); setAsking(true); }} className="block w-full rounded-sm px-2 py-1.5 text-left text-body text-primary transition-colors hover:bg-muted focus-visible:bg-muted pointer-coarse:min-h-11">New input</button>
              </PopoverContent>
            </Popover>
          }>
            <textarea ref={textRef} rows={isGate ? 2 : 6} value={draft.task} placeholder={body.placeholder} spellCheck={draft.tool !== "tool:bash"}
              onChange={(e) => commit({ task: e.target.value })} className={cn(TEXT, isGate ? "" : "min-h-32", draft.tool === "tool:bash" && CODE)} />
          </Field>
        )}
        {asking && <NewInput start taken={conduitInputs} onAdd={(name, about) => { onAddInput(name, about); insert(name); }} onDone={() => setAsking(false)} />}

        {isFlow && draft.tasks && Object.entries(inputs).map(([key, value]) => (
          <Field key={key} label={key}><Input value={value} onChange={(e) => setInput(key, e.target.value)} /></Field>
        ))}
        {called && Object.entries(called.inputs).map(([key, hint]) => (
          <Field key={key} label={key} end={inputs[key] !== undefined && <IconButton label={`Remove input ${key}`} className="size-6" onClick={() => dropInput(key)}><X /></IconButton>}>
            <Input value={inputs[key] ?? ""} placeholder={hintStr(hint)} onChange={(e) => setInput(key, e.target.value)} />
          </Field>
        ))}
        {isGate && (
          <Field label="What you fill in" plain>
            <div className="grid gap-2">
              {Object.entries(inputs).map(([key, value]) => (
                <div key={key} className="flex items-end gap-1">
                  <label className="min-w-0 flex-1 text-label text-muted-foreground">{key}<Input value={value} onChange={(e) => setInput(key, e.target.value)} className="mt-0.5" /></label>
                  <IconButton label={`Remove input ${key}`} className="mb-1" onClick={() => dropInput(key)}><X /></IconButton>
                </div>
              ))}
              <NewInput label="Add a field" second="What it asks" taken={inputs} onAdd={setInput} />
              <label className={CHECK}>
                <input type="checkbox" checked={draft.approval ?? false} onChange={(e) => commit({ approval: e.target.checked })} />
                <span>Approval: only a yes goes on
                  {draft.approval && <span className="block text-label text-muted-foreground">Any other answer fails the run. It needs exactly one input, the question.</span>}
                </span>
              </label>
            </div>
          </Field>
        )}
      </div>

      {draft.tool.startsWith("harness:") && <Agent draft={draft} setDraft={setDraft} commit={commit} />}

      <div className="grid gap-4 px-5 pt-3 pb-6">
        <Waits draft={draft} commit={commit} />
        <Loop draft={draft} commit={commit} />
      </div>
    </div>
  );
}

interface PartProps { draft: ConduitTask; commit: (patch: Partial<ConduitTask>) => void }

/** Who does it: any agent the server knows, with the model and effort it offers. */
function Agent({ draft, setDraft, commit }: PartProps & { setDraft: (task: ConduitTask) => void }) {
  const list = useId();
  const [, agent = "", model = "", effort = ""] = draft.tool.split(":");
  const set = (agent: string, model: string, effort: string) => {
    const tool = `harness:${agent}${model ? `:${model}${effort ? `:${effort}` : ""}` : ""}` as ConduitTask["tool"];
    // A cleared agent field is mid-edit, not a harness named "": keep it local
    // until a name is typed, so the conduit never holds `harness:`.
    if (agent.trim()) commit({ tool });
    else setDraft({ ...draft, tool });
  };
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4 border-b border-border px-5 pt-3 pb-5">
      <div className="col-span-2">
        <Field label="Agent">
          <Input list={list} value={agent} placeholder="claude-code" onChange={(e) => set(e.target.value, model, effort)} />
        </Field>
        <datalist id={list}>
          {TOOL_META.filter((item) => item.name.startsWith("harness:")).map((item) => <option key={item.name} value={item.name.slice("harness:".length)}>{item.label}</option>)}
        </datalist>
      </div>
      <Field label="Model"><Input value={model} placeholder="Its own choice" onChange={(e) => set(agent, e.target.value, effort)} /></Field>
      <Field label="Effort"><Input value={effort} disabled={!model} placeholder={model ? "Its own choice" : "Needs a model"} onChange={(e) => set(agent, model, e.target.value)} /></Field>
      <div className="col-span-2">
        <Field label="Permissions">
          <select value={draft.permissions ?? ""} onChange={(e) => commit({ permissions: (e.target.value || undefined) as ConduitTask["permissions"] })} className={CHOICE}>
            <option value="">As in your settings (or everything)</option>
            <option value="full">Everything</option>
            <option value="edits">Read and change files</option>
            <option value="read-only">Only read</option>
          </select>
        </Field>
      </div>
    </div>
  );
}

/** What has to be done before it, and what that has to have said. */
function Waits({ draft, commit }: PartProps) {
  return (
    <Field label="Waits for" plain>
      {draft.dependsOn.length === 0 && <p className="text-body text-muted-foreground">Nothing. It runs at the start.</p>}
      <ul className="grid gap-3">
        {draft.dependsOn.map((dep) => {
          const condition = draft.conditions?.[dep];
          const kind: EdgeKind = condition?.kind ?? "depends_on";
          const gate = (next: Exclude<EdgeKind, "depends_on">, pattern: string) =>
            commit({ conditions: { ...draft.conditions, [dep]: { ...condition, kind: next, pattern } } });
          return (
            <li key={dep}>
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate text-body">{dep}</span>
                <select aria-label={`When ${dep} is done`} value={kind} className={cn(CHOICE, "w-auto")} onChange={(e) => {
                  const next = e.target.value as EdgeKind;
                  if (next === "depends_on") commit({ conditions: withoutCondition(draft, dep) });
                  else gate(next, condition?.pattern ?? "");
                }}>
                  {KINDS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
                <IconButton label={`Remove dependency ${dep}`} onClick={() => commit({ dependsOn: draft.dependsOn.filter((x) => x !== dep), conditions: withoutCondition(draft, dep) })}><X /></IconButton>
              </div>
              {kind !== "depends_on" && (
                <Input aria-label={`What ${dep} says`} value={condition?.pattern ?? ""} placeholder="READY" spellCheck={false}
                  onChange={(e) => gate(kind, e.target.value)} className={cn("mt-1.5", CODE)} />
              )}
            </li>
          );
        })}
      </ul>
    </Field>
  );
}

const NO_LOOP: Partial<ConduitTask> = { repeat: undefined, until: null, while: null, onExhaust: "complete", onFailedTry: "retry", stagnationLimit: null };

/** Do it again, until it says what it has to. */
function Loop({ draft, commit }: PartProps) {
  const times = draft.repeat ?? 1;
  const [typed, setTyped] = useState(String(times));
  useEffect(() => setTyped(String(times)), [times]);
  const rule = draft.until ?? draft.while ?? null;
  const { condition } = parseDependency(`it.${rule}`);
  // "Until it says X" and "while it does not say X" are the same loop.
  const ends = rule == null ? "" : (condition?.kind === "not_match") === (draft.until != null) ? "lacks" : "has";
  const said = condition?.pattern ?? rule ?? "";
  const on = (kind: "match" | "not_match", pattern: string) => formatDependency("it", { kind, quote: condition?.quote, pattern }).slice(3);

  return (
    <>
      <Field label="Runs up to" hint={times > 1 && !ends ? "It runs this many times, also when nothing changes." : undefined}>
        <span className="flex items-center gap-2 text-body">
          <Input type="number" min={1} value={typed} className="w-20" onChange={(e) => {
            setTyped(e.target.value);
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n > 1) commit({ repeat: n });
          }} onBlur={() => {
            // Only now, for a 1 may be the beginning of 12.
            if (!(Number(typed) > 1) && times > 1) commit(NO_LOOP);
            else setTyped(String(times));
          }} />
          {times === 1 ? "time" : "times"}
        </span>
      </Field>
      {times > 1 && (
        <div className="grid gap-3">
          <Field label="Stops early">
            <select value={ends} className={CHOICE} onChange={(e) => commit(e.target.value
              ? { until: on(e.target.value === "has" ? "match" : "not_match", said), while: null }
              : { until: null, while: null, onExhaust: "complete", onFailedTry: "retry" })}>
              <option value="">No</option>
              <option value="has">Once it says</option>
              <option value="lacks">Once it no longer says</option>
            </select>
          </Field>
          {ends && <>
            <Input aria-label="What it says" value={said} placeholder="TESTS PASSED" spellCheck={false} className={cn("-mt-1.5", CODE)}
              onChange={(e) => commit({ [draft.until != null ? "until" : "while"]: on(condition?.kind ?? "match", e.target.value) })} />
            <label className={CHECK}>
              <input type="checkbox" checked={draft.onExhaust === "fail"} onChange={(e) => commit({ onExhaust: e.target.checked ? "fail" : "complete" })} />
              <span>Fail the run if it never does
                {draft.onExhaust !== "fail" && <span className="block text-label text-muted-foreground">Now the next steps go on with its last result.</span>}
              </span>
            </label>
            <label className={CHECK}>
              <input type="checkbox" checked={draft.onFailedTry === "fail"} onChange={(e) => commit({ onFailedTry: e.target.checked ? "fail" : "retry" })} />
              Fail at the first try that fails
            </label>
          </>}
        </div>
      )}
    </>
  );
}
