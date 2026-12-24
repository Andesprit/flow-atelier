import { cn } from "@/lib/cn";
import { NeedsYou } from "@/components/NeedsYou";
import { StateIcon } from "@/features/work/ui";
import type { SessionState } from "@/features/work/types";

/** Every word the server and this page have for how a run goes, as one look and one label. */
const STATES: Record<string, { state: SessionState; ended?: string; label: string }> = {
  running: { state: "working", label: "Running" },
  live: { state: "working", label: "Running" },
  waiting: { state: "blocked", label: "Needs you" },
  needs_input: { state: "blocked", label: "Needs you" },
  completed: { state: "done", label: "Done" },
  done: { state: "done", label: "Done" },
  failed: { state: "failed", label: "Failed" },
  crashed: { state: "failed", label: "Cut off" },
  stopped: { state: "idle", ended: "cancelled", label: "Stopped" },
  cancelled: { state: "idle", ended: "cancelled", label: "Stopped" },
  pending: { state: "idle", label: "Not yet" },
  skipped: { state: "ended", label: "Skipped" },
};

export const runLabel = (status: string) => STATES[status]?.label ?? status;

export function RunIcon({ status }: { status: string }) {
  const { state, ended } = STATES[status] ?? { state: "ended" as const, ended: undefined };
  return <StateIcon state={state} ended={ended} />;
}

/** How a run goes, in a shape and a word. */
export function RunState({ status, after, className, testId }: { status: string; after?: string; className?: string; testId?: string }) {
  const asks = STATES[status]?.state === "blocked";
  return (
    <span data-testid={testId} className={cn("inline-flex items-center gap-1.5 text-label", STATES[status]?.state === "failed" && "text-destructive", className)}>
      {asks ? <NeedsYou /> : <><RunIcon status={status} />{runLabel(status)}</>}{after}
    </span>
  );
}
