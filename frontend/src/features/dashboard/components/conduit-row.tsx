import type { Conduit } from "@/types/conduit";
import { cn } from "@/lib/cn";
import { FlowThumb } from "@/features/flow/FlowMap";
import { plural } from "@/features/work/Steps";

export function ConduitRow({ conduit, active, onClick }: { conduit: Conduit; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} title={conduit.description}
      className={cn("flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted", active && "bg-muted")}>
      <FlowThumb steps={conduit.tasks} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-item font-semibold leading-tight">{conduit.name}</span>
          <span className="shrink-0 text-label tabular-nums text-muted-foreground">{plural(conduit.tasks.length, "step")}</span>
        </span>
        <span className="mt-0.5 block truncate text-label leading-snug text-muted-foreground">{conduit.description}</span>
      </span>
    </button>
  );
}
