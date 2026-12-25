import { ChevronRight } from "lucide-react";
import { useConduits } from "@/services/ConduitProvider";
import { FlowThumb } from "@/features/flow/FlowMap";
import { plural } from "@/features/work/Steps";

/** The workflows that can go on the board. */
export function ConduitFlow({ onPick }: { onPick: (name: string) => void }) {
  const { conduits } = useConduits();
  if (!conduits.length) return <p className="text-body text-muted-foreground">There are no workflows yet. Make one in the Designer.</p>;
  return (
    <div className="-mx-2 max-h-80 overflow-auto">
      {conduits.map((c) => (
        <button key={c.name} type="button" onClick={() => onPick(c.name)}
          className="flex w-full items-center gap-3 rounded-sm px-2 py-2 text-left transition-colors hover:bg-muted">
          <FlowThumb steps={c.tasks} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-item font-semibold leading-tight">{c.name}</span>
            {c.description && <span className="line-clamp-2 text-label leading-snug text-muted-foreground">{c.description}</span>}
          </span>
          <span className="shrink-0 text-label tabular-nums text-muted-foreground">{plural(c.tasks.length, "step")}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      ))}
    </div>
  );
}
