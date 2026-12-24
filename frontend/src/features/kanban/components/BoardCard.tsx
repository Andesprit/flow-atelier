import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { Task } from "@/types/task";
import type { Conduit } from "@/types/conduit";
import { toolLabel } from "@/constants/tools";
import { FlowThumb, StepMark } from "@/features/flow/FlowMap";

/** What a card on the board looks like, wherever it is on its way. */
export const BoardCard = forwardRef<HTMLElement, Omit<HTMLAttributes<HTMLElement>, "onClick"> & {
  task: Task;
  conduit?: Conduit;
  selected?: boolean;
  onOpen?: () => void;
  /** Buttons beside its name. */
  tools?: ReactNode;
}>(({ task, conduit, selected, onOpen, tools, children, className, ...rest }, ref) => {
  const desc = task.description || conduit?.description;
  return (
    // The button of the name covers the card, so that a click anywhere opens it and the other buttons lie above it.
    <article ref={ref} data-task-id={task.name} data-selected={selected || undefined} {...rest}
      className={cn("group relative rounded-md border border-border bg-card p-3 transition-colors hover:border-border-strong focus-within:outline-2 focus-within:outline-primary data-selected:border-primary", className)}>
      <div className="flex items-start gap-2.5">
        {conduit ? <FlowThumb steps={conduit.tasks} className="-my-0.5" /> : <span className="-my-0.5 grid size-10 shrink-0 place-items-center"><StepMark tool={task.tool ?? "tool:bash"} /></span>}
        <div className="min-w-0 flex-1">
          <h3 className="text-item font-semibold leading-tight">
            <button type="button" onClick={onOpen} className="block w-full truncate text-left after:absolute after:inset-0 focus-visible:outline-none">{task.name}</button>
          </h3>
          <p className="mt-0.5 line-clamp-2 text-label leading-snug text-muted-foreground">{desc || (task.tool ? toolLabel(task.tool) : null)}</p>
        </div>
        {tools && <div className="relative z-[1] -my-1 -mr-1 flex shrink-0 items-center gap-0.5">{tools}</div>}
      </div>
      {children}
    </article>
  );
});
BoardCard.displayName = "BoardCard";
