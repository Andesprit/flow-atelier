import React from "react";
import type { PriorFlow } from "@/types/flow";
import { fmtDuration, fmtRelative } from "@/utils/format";
import { cn } from "@lib/cn";

export interface Row {
  flowId: string;
  conduit: string;
  startedAt: number;
  duration: number | undefined;
  state: PriorFlow["status"];
  tag: string;
  isConduit?: boolean;
  /** Folder the run belongs to; only its last part is shown. */
  project?: string;
}

/** Shared with the header row. A phone has no room for the duration. */
export const HIST_COLS =
  "grid grid-cols-[8px_1fr_68px_80px] gap-3 pr-3 sm:grid-cols-[8px_1fr_64px_72px_80px] sm:gap-4";

export const HistRow = React.forwardRef<
  HTMLLIElement,
  { row: Row; onClick?: () => void }
>(function HistRow({ row, onClick }, ref) {
  const running = row.state === "running";
  return (
    <li
      ref={ref}
      data-testid={running ? "hist-row-running" : "hist-row"}
      data-state={row.state}
      onClick={onClick}
      className={cn(
        HIST_COLS,
        "items-center py-2.5 font-mono text-body",
        onClick && "cursor-pointer hover:bg-muted/40 transition-colors",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          row.state === "running" &&
            "bg-primary shadow-[0_0_0_3px_oklch(0.78_0.155_70/0.18)] motion-safe:animate-pulse",
          row.state === "done" && "bg-[color:var(--color-ok)]",
          (row.state === "failed" || row.state === "crashed") && "bg-destructive",
          row.state === "waiting" && "bg-warning",
          row.state === "cancelled" && "bg-muted-foreground",
        )}
      />
      <div className="min-w-0">
        <div className="truncate text-foreground">
          {row.conduit}
        </div>
        {/* "conduit" sat under every row and told nobody anything; the project
            tells two runs of the same recipe apart. */}
        <div className="truncate text-micro text-muted-foreground" title={row.project}>
          {!row.isConduit && (
            <span className="mr-2" style={{ color: "var(--color-type-task)" }}>Task</span>
          )}
          {row.project?.split(/[\\/]/).filter(Boolean).pop()}
        </div>
      </div>
      <span className="hidden text-muted-foreground sm:inline">
        {fmtDuration(row.duration ?? 0)}
      </span>
      <span className="text-muted-foreground">
        {running ? "running" : fmtRelative(row.startedAt)}
      </span>
      <span
        className={cn(
          "text-right text-mini font-medium first-letter:uppercase",
          running ? "text-primary" : "text-muted-foreground",
          (row.state === "failed" || row.state === "crashed") && "text-destructive",
          row.tag === "waiting" && "text-warning",
        )}
      >
        {row.tag}
      </span>
    </li>
  );
});
