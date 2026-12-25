import { X } from "lucide-react";
import type { ReactNode } from "react";
import type { Conduit, InputSpec, ToolType } from "@/types/conduit";
import { hintStr } from "@/types/conduit";
import { Input } from "@/components/ui/input";
import { IconButton } from "@/features/work/ui";
import { InteractionSettings } from "./InteractionSettings";
import { Field, TEXT } from "@/components/ui/field";
import { NewInput } from "./NewInput";
import { StepKinds } from "./menus";

interface Props {
  conduit: Conduit;
  /** It has no file yet, so its name can still change. */
  isNew: boolean;
  onChange: (patch: Partial<Conduit>) => void;
  onAddTask: (tool: ToolType) => void;
  onAddInput: (name: string, hint: string) => void;
  onRemoveInput: (name: string) => void;
}

const Part = ({ title, about, children }: { title: string; about?: string; children: ReactNode }) => (
  <section className="border-b border-border px-5 py-5 last:border-b-0">
    <h2 className="text-item font-semibold">{title}</h2>
    {about && <p className="mt-0.5 text-label leading-snug text-muted-foreground">{about}</p>}
    <div className="mt-3">{children}</div>
  </section>
);

/** The workflow as a whole, while no step is chosen. */
export function ToolPanel({ conduit, isNew, onChange, onAddTask, onAddInput, onRemoveInput }: Props) {
  const inputs = Object.entries(conduit.inputs) as [string, string | InputSpec][];
  return (
    <div data-testid="designer-tool-panel">
      <section className="grid gap-3 border-b border-border px-5 pt-4 pb-5">
        {isNew && <Field label="Name"><Input value={conduit.name} placeholder="release-check" onChange={(e) => onChange({ name: e.target.value })} /></Field>}
        <Field label="What it does">
          <textarea rows={2} value={conduit.description} placeholder="Checks a release and writes its note" onChange={(e) => onChange({ description: e.target.value })} className={TEXT} />
        </Field>
      </section>
      <Part title="Add a step" about="It begins a stream of its own. To go on from a step, press the + under it.">
        <div className="-mx-2"><StepKinds onPick={onAddTask} /></div>
      </Part>
      <Part title="Inputs" about="What a person gives when it starts. Steps use them in their text.">
        {inputs.length > 0 && (
          <ul className="mb-2">
            {inputs.map(([name, hint]) => (
              <li key={name} className="flex min-h-10 items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium leading-tight">{name}</span>
                  {hintStr(hint) && <span className="block truncate text-label leading-tight text-muted-foreground">{hintStr(hint)}</span>}
                </span>
                <IconButton label={`Remove input ${name}`} onClick={() => onRemoveInput(name)}><X /></IconButton>
              </li>
            ))}
          </ul>
        )}
        <NewInput taken={conduit.inputs} onAdd={onAddInput} />
      </Part>
      <InteractionSettings key={conduit.name} value={conduit.interaction} onChange={(interaction) => onChange({ interaction })} />
    </div>
  );
}
