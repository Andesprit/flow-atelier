import type { ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { cn } from "@/lib/cn";
import type { ColumnId } from "@/types/task";

/** One stage of the board. The mark above it stands on the line that the cards go along. */
export function KanbanColumn({ id, title, count, children }: { id: ColumnId; title: string; count: number; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section ref={setNodeRef} data-testid={`column-${id}`} data-column={id} aria-labelledby={`column-${id}`} className="flex min-h-0 min-w-0 flex-col">
      <div aria-hidden className="board-line" data-stage={id}><span /></div>
      <h2 id={`column-${id}`} className="flex items-baseline gap-2 pt-1 pb-3 text-item font-semibold">
        {title}
        <span className="text-label font-normal tabular-nums text-muted-foreground">{count}</span>
      </h2>
      <div className={cn("-mx-2 flex min-h-24 flex-1 flex-col gap-2 rounded-md px-2 pb-4 transition-colors lg:overflow-y-auto", isOver && "bg-flow/8 outline-2 -outline-offset-2 outline-flow/50")}>
        {children}
      </div>
    </section>
  );
}
