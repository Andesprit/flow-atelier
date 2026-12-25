import { useCallback } from "react";
import { Square } from "lucide-react";
import type { Task } from "@/types/task";
import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import { useTaskStore } from "@/runner";
import { NeedsYou } from "@/components/NeedsYou";
import { IconButton, StateIcon } from "@/features/work/ui";
import { BoardCard } from "./BoardCard";

interface Props {
  task: Task;
  selected?: boolean;
  onClick?: () => void;
  /** Stops the run; no button is shown without it. */
  onCancel?: () => void;
}

/** More steps than this are a line without marks. */
const MANY = 14;

export function TaskCardRunning({ task: initialTask, selected, onClick, onCancel }: Props) {
  const selectThisTask = useCallback((s: { tasks: Task[] }) => s.tasks.find((t) => t.name === initialTask.name), [initialTask.name]);
  const task = useTaskStore(selectThisTask) ?? initialTask;
  const { conduits } = useConduits();
  const conduit = getConduitSync(task.name, conduits);
  const flow = task.flow!;
  const steps = conduit?.tasks ?? [];
  const asks = !!flow.hitlRequest;
  const done = steps.filter((t) => flow.taskStatuses[t.name] === "done").length;
  const now = steps.filter((t) => flow.taskStatuses[t.name] === "running").map((t) => t.name);
  const last = flow.logLines[flow.logLines.length - 1];

  return (
    <BoardCard data-testid="task-card-running" task={task} conduit={conduit} selected={selected} onOpen={onClick}
      tools={onCancel && <IconButton label="Stop" data-testid="cancel-button" onClick={onCancel}><Square className="fill-current !size-3" /></IconButton>}>
      <div className="mt-2.5 grid gap-1.5 pl-[46px]">
        {steps.length > 0 && (
          <div aria-hidden className="flow-beads" style={{ "--done": steps.length > 1 ? done / steps.length : done } as React.CSSProperties}>
            {steps.length > 1 && steps.length <= MANY && steps.map((t) => {
              const status = flow.taskStatuses[t.name] ?? "pending";
              return <span key={t.name} data-bead={status === "running" && asks ? "asks" : status} />;
            })}
          </div>
        )}
        <p className="flex min-w-0 items-center gap-1.5 text-label">
          {asks ? <NeedsYou /> : <StateIcon state="working" />}
          <span className="min-w-0 truncate">{now.join(", ") || (asks ? "" : "Running")}</span>
          {steps.length > 0 && <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{done} of {steps.length}</span>}
        </p>
        {last && !asks && <p className={`truncate text-label ${last.level === "err" ? "text-destructive" : "text-muted-foreground"}`}>{last.text}</p>}
      </div>
    </BoardCard>
  );
}
