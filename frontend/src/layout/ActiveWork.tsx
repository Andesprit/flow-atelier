import { useState } from "react";
import { Link } from "react-router-dom";
import { cn } from "@lib/cn";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAllLiveRuns, type OpenRunState, type RunOrigin } from "@/context/LiveRunsContext";
import { StateIcon } from "@/features/work/ui";
import { waitingFlowIds } from "@/hooks/useConduit";

interface Item {
  origin: RunOrigin;
  flowId: string;
  conduitName: string;
  waiting: boolean;
}

/** Top-level runs still going, the ones parked on a person first. */
function useActiveItems(): Item[] {
  const all = useAllLiveRuns();
  const items: Item[] = [];
  for (const origin of ["dashboard", "kanban"] as const) {
    // Waiting is worked out per session: a child run's parent is always in the
    // same session as the child.
    const runs = all.filter((x) => x.origin === origin).map((x) => x.run);
    const waiting = waitingFlowIds(runs);
    for (const r of runs) {
      if (r.parentFlowId || r.status !== "running") continue;
      items.push({ origin, flowId: r.flowId, conduitName: r.conduitName, waiting: waiting.has(r.flowId) });
    }
  }
  return items.sort((a, b) => Number(b.waiting) - Number(a.waiting));
}

const FROM: Record<RunOrigin, string> = { dashboard: "Dashboard", kanban: "Kanban" };

const describe = (i: Item) =>
  `${i.conduitName || i.flowId} ${i.waiting ? "needs you" : "is running"} (${FROM[i.origin]})`;

const chip =
  "inline-flex h-11 shrink-0 items-center rounded-full focus-visible:outline-2 focus-visible:outline-primary max-sm:min-w-9 max-sm:justify-center lg:h-8";

/**
 * Shown on every screen while work started in this tab is still going: the
 * way back to the drawer or card that has its controls, and the answer box when
 * it is waiting on someone. Following it never starts, resumes or re-runs work.
 */
export function ActiveWork() {
  const items = useActiveItems();
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;

  const waiting = items.filter((i) => i.waiting).length;
  // Only its number on a phone: the names of the pages fill the bar.
  const text = (
    <span aria-hidden className={cn("flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-full px-2.5 text-label font-semibold", waiting ? "bg-sign text-sign-foreground" : "bg-muted text-foreground")}>
      {!waiting && <StateIcon state="working" />}
      <span>{waiting || items.length}<span className="max-sm:hidden"> {waiting ? (waiting === 1 ? "needs you" : "need you") : "running"}</span></span>
    </span>
  );

  if (items.length === 1) {
    const [only] = items;
    return (
      <Link
        to={`/${only.origin}`}
        state={{ openFlowId: only.flowId } satisfies OpenRunState}
        data-testid="active-work"
        aria-label={`${describe(only)}. Open its controls.`}
        title={describe(only)}
        className={chip}
      >
        {text}
      </Link>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-testid="active-work"
        aria-label={`${items.length} runs going, ${waiting} of them ${waiting === 1 ? "needs" : "need"} you. Choose one to open its controls.`}
        className={cn(chip, "cursor-pointer")}
      >
        {text}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1">
        <ul aria-label="Runs going">
          {items.map((i) => (
            <li key={`${i.origin}:${i.flowId}`}>
              <Link
                to={`/${i.origin}`}
                state={{ openFlowId: i.flowId } satisfies OpenRunState}
                onClick={() => setOpen(false)}
                aria-label={`${describe(i)}. Open its controls.`}
                className="flex min-h-11 items-center gap-2.5 rounded-sm px-2 py-1.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
              >
                <StateIcon state={i.waiting ? "blocked" : "working"} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium leading-tight">{i.conduitName || i.flowId}</span>
                  <span className="block text-label leading-tight text-muted-foreground">{i.waiting ? "Needs you" : "Running"} · {FROM[i.origin]}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
