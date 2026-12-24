import { useEffect, useState } from "react";
import { getSchedulerStatus, type SchedulerStatus } from "@/services/api/schedules";
import type { ScheduledJob } from "@/types/schedule";
import { Button } from "@/components/ui/button";
import { Plus, Trash2 } from "lucide-react";
import { runLabel } from "@/features/run/states";
import { IconButton } from "@/features/work/ui";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

interface Props {
  jobs: ScheduledJob[];
  onDelete?: (id: string) => void;
  onAdd?: () => void;
}

const DAY_LABELS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function fmtDays(job: ScheduledJob): string {
  const { schedule } = job;
  if (schedule.mode === "once") {
    if (!schedule.runAt) return "Once";
    const d = new Date(schedule.runAt);
    return d.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  if (schedule.everyMinutes) return `Every ${schedule.everyMinutes} minutes`;
  const dayStr = schedule.days?.map((d) => DAY_LABELS[d]).join(", ") ?? "";
  const timeStr = schedule.times?.join(", ") ?? "";
  return [dayStr, timeStr].filter(Boolean).join(" · ");
}

export function ScheduledJobs({ jobs, onDelete, onAdd }: Props) {
  const [pendingDelete, setPendingDelete] = useState<ScheduledJob | null>(null);
  const [status, setStatus] = useState<SchedulerStatus | null>();
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await getSchedulerStatus();
        if (active) setStatus(next);
      } catch { if (active) setStatus(null); }
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [jobs]);
  const entries = new Map(status?.entries.map(entry => [entry.id, entry]));

  return (
    <div>
      <div className="mb-2 flex items-start gap-3">
        <p role="status" className="min-w-0 flex-1 text-label leading-snug text-muted-foreground">
          {status ? <>
            <strong className="font-semibold text-foreground">{status.active ? "Scheduler active" : "Scheduler off"}</strong> · {status.timezone}
            {!status.active && <span className="block">Nothing runs on its own until you start <code className="font-mono text-mini">atelier schedule daemon</code>.</span>}
          </> : status === null ? "Scheduler status unavailable" : "Checking the scheduler…"}
        </p>
        {onAdd && <Button variant="outline" size="sm" onClick={onAdd}><Plus className="size-4" aria-hidden /> Add</Button>}
      </div>

      {jobs.length === 0 && <p className="py-6 text-body text-muted-foreground">Nothing is scheduled. Choose a time and a workflow runs on its own.</p>}
      <ul>
        {jobs.map((job) => {
          const entry = entries.get(job.id);
          const name = job.schedule.name || job.conduitName;
          const once = job.schedule.mode === "once";
          return (
            <li key={job.id} data-testid="scheduled-job-row" data-status={job.status} className="flex items-start gap-2 border-b border-border py-2.5 last:border-b-0">
              <div className="min-w-0 flex-1 text-label leading-snug text-muted-foreground [overflow-wrap:anywhere]">
                <p className="truncate text-item font-semibold leading-tight text-foreground">{name}</p>
                <p>{[name !== job.conduitName && job.conduitName, fmtDays(job) + (once ? ", browser time" : "")].filter(Boolean).join(" · ")}</p>
                <p>{entry?.folder ?? job.runPath}</p>
                {entry && <p>{entry.nextFire
                  ? (status?.active ? "Next " : "Planned while off ") + entry.nextFire.replace("T", " ") + " · " + entry.timezone
                  : once && job.runsCompleted > 0 ? "It has run" : "No next run"}</p>}
                {entry?.lastStatus && <p title={entry.lastFlowId ?? undefined}>Last run: {entry.lastStatus === "succeeded" ? "Done" : runLabel(entry.lastStatus)}</p>}
              </div>
              {onDelete && <IconButton label={`Delete schedule ${name}`} onClick={() => setPendingDelete(job)}><Trash2 /></IconButton>}
            </li>
          );
        })}
      </ul>

      <Dialog open={!!pendingDelete} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete {pendingDelete?.schedule.name || pendingDelete?.conduitName}?</DialogTitle>
            <DialogDescription>It does not run on its own any more. The workflow and its runs stay.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (pendingDelete) onDelete?.(pendingDelete.id);
                setPendingDelete(null);
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
