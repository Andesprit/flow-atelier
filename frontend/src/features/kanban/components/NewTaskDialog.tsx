import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import { useTaskStore } from "@/runner";
import type { Task } from "@/types/task";
import { toolLabel } from "@/constants/tools";
import { cn } from "@/lib/cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, TEXT } from "@/components/ui/field";
import { FlowThumb, StepMark } from "@/features/flow/FlowMap";
import { useNewTaskDialog } from "./useNewTaskDialog";
import { ConduitFlow } from "./ConduitFlow";
import { InputFields } from "./InputFields";
import { StepForm, StepPick } from "./TaskFlow";
import { WhereFields } from "./WhereFields";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editTask?: Task;
  projectId: string;
  onRun?: (taskName: string) => void;
}

/** The two things that can go on the board. */
const SPLIT = [
  { name: "a", dependsOn: [] }, { name: "b", dependsOn: ["a"] }, { name: "c", dependsOn: ["a"] }, { name: "d", dependsOn: ["b", "c"] },
];
const PICK = "flex items-center gap-3 rounded-md border border-border px-4 py-4 text-left transition-colors hover:border-border-strong hover:bg-muted";

export function NewTaskDialog({ open, onOpenChange, editTask, projectId, onRun }: Props) {
  const { conduits } = useConduits();
  const s = useNewTaskDialog({ open, onOpenChange, editTask, projectId, onRun });
  const editConduit = editTask && getConduitSync(editTask.name, conduits);
  const missing = !!editTask?.recipeScope && !editConduit;
  const setValue = (name: string, value: string) => s.setValues((v) => ({ ...v, [name]: value }));
  const where = (fixed?: boolean) => (
    <WhereFields projects={s.projects} projectId={s.selectedProjectId} onProject={fixed ? undefined : s.setSelectedProjectId}
      runPath={s.runPath} onRunPath={s.setRunPath} />
  );
  const isShell = editTask?.tool === "tool:bash";

  return (
    <Dialog open={open} onOpenChange={s.handleOpenChange}>
      <DialogContent data-testid="new-task-dialog">
        <DialogHeader>
          <DialogTitle>{s.stepTitle()}</DialogTitle>
          <DialogDescription>{s.stepDesc()}</DialogDescription>
        </DialogHeader>

        {s.step === "pick" && (
          <div className="grid gap-3">
            <button type="button" onClick={() => s.setStep("conduit-select")} className={PICK}>
              <FlowThumb steps={SPLIT} />
              <span>
                <span className="block text-item font-semibold leading-tight">A workflow</span>
                <span className="block text-label text-muted-foreground">Run one that you have</span>
              </span>
            </button>
            <button type="button" onClick={() => s.setStep("task-nodes")} className={PICK}>
              <span className="grid size-10 place-items-center"><StepMark tool="harness:" /></span>
              <span>
                <span className="block text-item font-semibold leading-tight">One step</span>
                <span className="block text-label text-muted-foreground">A command, a question or an agent</span>
              </span>
            </button>
          </div>
        )}

        {s.step === "conduit-select" && <ConduitFlow onPick={s.selectConduitAndAdvance} />}
        {s.step === "conduit-inputs" && (
          <div className="grid gap-4">
            <InputFields inputs={s.conduit.inputs} values={s.values} onChange={setValue} />
            {where()}
          </div>
        )}

        {s.step === "task-nodes" && (
          <StepPick nodes={s.nodes} onPick={s.openNodeForm} onEdit={s.editNode} onRemove={(i) => s.setNodes((prev) => prev.filter((_, j) => j !== i))} />
        )}
        {s.step === "node-detail" && (
          <div className="grid gap-4">
            <StepForm tool={s.selectedTool} form={s.nodeForm} onChange={(patch) => s.setNodeForm((f) => ({ ...f, ...patch }))} errors={s.fieldErrors} />
            {where()}
          </div>
        )}

        {s.step === "run-task" && editTask && (
          <div className="grid gap-4">
            {editConduit && <InputFields inputs={editConduit.inputs} values={s.values} onChange={setValue} />}
            {!editConduit && (
              <Field label={isShell ? "Command" : "What it does"} hint={editTask.tool && toolLabel(editTask.tool)}>
                <textarea value={s.runPrompt} rows={3} spellCheck={!isShell} onChange={(e) => s.setRunPrompt(e.target.value)} className={cn(TEXT, isShell && "font-mono text-label")} />
              </Field>
            )}
            {where(true)}
          </div>
        )}

        {missing && <p role="alert" className="text-body text-destructive">This workflow is not here any more. Bring its file back before you start the card.</p>}
        {s.preview.panel}
        {s.step === "run-task" && editTask?.needsReview && (
          <p className="text-label text-muted-foreground">Check the folder and give the inputs again. What you type on a card is not kept in this browser.</p>
        )}
        <DialogFooter>
          {s.step !== "pick" && s.step !== "run-task" && (
            <Button type="button" variant="ghost" size="sm" onClick={s.backStep} className="mr-auto">Back</Button>
          )}
          {s.step === "run-task" && editTask && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="ntd-remove"
              onClick={() => {
                useTaskStore.getState().remove(editTask.name);
                onOpenChange(false);
              }}
              className="mr-auto text-muted-foreground hover:text-destructive"
            >
              Remove
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>{s.step === "task-nodes" && s.nodes.length ? "Done" : "Cancel"}</Button>
          {s.step === "conduit-inputs" && (
            <Button type="button" size="sm" data-testid="ntd-submit" disabled={!s.preview.ready} onClick={s.submitConduit}>Add to the board</Button>
          )}
          {s.step === "run-task" && (
            <Button type="button" size="sm" data-testid="ntd-submit" disabled={missing || !s.preview.ready || (!!editTask?.tool && !s.runPrompt.trim())} onClick={s.runTask}>Run</Button>
          )}
          {s.step === "node-detail" && <Button type="button" size="sm" onClick={s.saveNode}>Add to the board</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
