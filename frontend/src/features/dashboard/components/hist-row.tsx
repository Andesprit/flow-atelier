import type { PriorFlow } from "@/types/flow";
import { fmtRelative } from "@/utils/format";
import { NeedsYou } from "@/components/NeedsYou";
import { RunIcon, runLabel } from "@/features/run/states";
import { took } from "@/features/work/ui";

export interface Row {
  flowId: string;
  conduit: string;
  startedAt: number;
  duration: number | undefined;
  state: PriorFlow["status"];
  /** Folder the run belongs to; only its last part is shown. */
  project?: string;
}

/** A run in the list: how it goes, what it is, where and since when. */
export function HistRow({ row, onClick }: { row: Row; onClick?: () => void }) {
  const going = row.state === "running" || row.state === "waiting";
  const project = row.project?.split(/[\\/]/).filter(Boolean).pop();
  return (
    // The row takes the click of its button, which is there for the keyboard.
    <li data-testid={going ? "hist-row-running" : "hist-row"} data-state={row.state} onClick={onClick}>
      <button type="button" className="flex w-full items-start gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted pointer-coarse:min-h-12">
        <span className="mt-0.5 grid h-5 place-items-center"><RunIcon status={row.state} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-item font-semibold leading-tight">{row.conduit}</span>
          <span className="block truncate text-label leading-snug text-muted-foreground" title={row.project}>
            {[runLabel(row.state), project, !going && row.duration ? took(row.duration / 1000) : undefined].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="mt-0.5 shrink-0 text-label tabular-nums text-muted-foreground">{row.state === "waiting" ? <NeedsYou /> : fmtRelative(row.startedAt)}</span>
      </button>
    </li>
  );
}
