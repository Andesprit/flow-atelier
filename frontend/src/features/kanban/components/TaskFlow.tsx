import { X } from "lucide-react";
import type { ConduitTask, ToolType } from "@/types/conduit";
import { slugifyTaskName } from "@/types/conduit";
import { cn } from "@/lib/cn";
import { toolLabel } from "@/constants/tools";
import { Field, TEXT } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { StepKinds } from "@/features/designer/components/menus";
import { StepMark } from "@/features/flow/FlowMap";
import { IconButton } from "@/features/work/ui";

type NodeForm = { name: string; description: string; task: string; runPath: string };

/** Who does the step, with the ones already on the board from this window. */
export function StepPick({ nodes, onPick, onEdit, onRemove }: {
  nodes: ConduitTask[];
  onPick: (tool: ToolType) => void;
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
}) {
  return (
    <div className="grid gap-4">
      {nodes.length > 0 && (
        <section aria-label="Added" className="rounded-md bg-field p-2">
          <h3 className="px-2 pb-1 text-label text-muted-foreground">Added to the board</h3>
          {nodes.map((n, i) => (
            <div key={i} className="flex items-center gap-1">
              <button type="button" onClick={() => onEdit(i)} className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 text-left transition-colors hover:bg-muted">
                <StepMark tool={n.tool} />
                <span className="truncate text-body font-medium">{n.name}</span>
                <span className="truncate text-label text-muted-foreground">{toolLabel(n.tool)}</span>
              </button>
              <IconButton label={`Take ${n.name} off this list`} onClick={() => onRemove(i)}><X /></IconButton>
            </div>
          ))}
        </section>
      )}
      <div className="-mx-2 max-h-[min(26rem,55dvh)] overflow-auto"><StepKinds onPick={onPick} /></div>
    </div>
  );
}

/** What the step is. */
export function StepForm({ tool, form, onChange, errors }: {
  tool: ToolType;
  form: NodeForm;
  onChange: (patch: Partial<NodeForm>) => void;
  errors: Record<string, string>;
}) {
  const shell = tool === "tool:bash";
  const said = (name: string) => errors[name] && <span className="text-destructive">{errors[name]}</span>;
  return (
    <>
      <Field label="Name" hint={said("name")}>
        <Input value={form.name} aria-invalid={!!errors.name} placeholder="run_the_tests" onChange={(e) => onChange({ name: slugifyTaskName(e.target.value) })} />
      </Field>
      <Field label="Description" hint={said("description")}>
        <Input value={form.description} aria-invalid={!!errors.description} placeholder="In a few words" onChange={(e) => onChange({ description: e.target.value })} />
      </Field>
      <Field label={shell ? "Command" : tool === "tool:hitl" ? "Question" : tool === "tool:conduit" ? "Workflow to run" : "What the agent does"}>
        <textarea value={form.task} rows={3} placeholder={shell ? "npm test" : undefined} spellCheck={!shell} onChange={(e) => onChange({ task: e.target.value })} className={cn(TEXT, shell && "font-mono text-label")} />
      </Field>
    </>
  );
}
