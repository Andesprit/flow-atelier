import { useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import { GripVertical, X } from "lucide-react";
import type { Task } from "@/types/task";
import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import { useTaskStore } from "@/runner";
import { NeedsYou } from "@/components/NeedsYou";
import { ago, IconButton, StateIcon } from "@/features/work/ui";
import { BoardCard } from "./BoardCard";
import { RemoveTaskDialog } from "./RemoveTaskDialog";

interface Props {
  task: Task;
  selected?: boolean;
  onClick?: () => void;
}

const HIDDEN = "opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100";

export function TaskCard({ task, selected, onClick }: Props) {
  const { conduits } = useConduits();
  const [removeOpen, setRemoveOpen] = useState(false);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `task-${task.name}`,
    data: { column: task.column, taskName: task.name },
  });
  const failed = Object.values(task.flow?.taskStatuses ?? {}).includes("failed");

  return (
    <>
      <BoardCard ref={setNodeRef} data-testid="task-card" task={task} conduit={getConduitSync(task.name, conduits)} selected={selected} onOpen={onClick}
        className={isDragging ? "opacity-40" : undefined}
        tools={<>
          <button type="button" {...listeners} {...attributes} data-testid="drag-handle" aria-label={`Drag task ${task.name}`}
            className={`flex size-7 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:bg-muted pointer-coarse:size-10 ${HIDDEN}`}>
            <GripVertical className="size-4" aria-hidden />
          </button>
          {(task.column === "todo" || task.column === "done") && (
            <IconButton label="Remove from the board" data-testid="remove-button" onClick={() => setRemoveOpen(true)} className={HIDDEN}><X /></IconButton>
          )}
        </>}>
        {task.flow?.hitlRequest ? <p className="mt-2 flex pl-[46px]"><NeedsYou /></p> : task.column === "done" && task.flow && (
          <p className="mt-2 flex items-center gap-1.5 pl-[46px] text-label text-muted-foreground">
            <StateIcon state={failed ? "failed" : "done"} /> {failed ? "Failed" : "Done"}<span className="ml-auto tabular-nums">{ago(task.flow.startedAt / 1000)}</span>
          </p>
        )}
      </BoardCard>
      <RemoveTaskDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        taskName={task.name}
        onConfirm={() => useTaskStore.getState().remove(task.name)}
      />
    </>
  );
}
