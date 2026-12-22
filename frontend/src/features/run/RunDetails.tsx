import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { fmtMSS } from "@/utils/format";
import type { RunSummary as Summary, RunView } from "@/types/run";
import { useRunFeed } from "./feed";
import { RunMap } from "./RunMap";
import { RunSummary } from "./RunSummary";
import { summaryRevision, useRunSummary } from "./summary";
import { TaskLog } from "./TaskLog";

const STATUS_STYLE: Record<string, string> = {
  running: "border-primary text-primary",
  completed: "border-ok text-ok",
  failed: "border-destructive text-destructive",
  crashed: "border-destructive text-destructive",
  needs_input: "border-warning text-warning",
};

/** The task to show when the link names none: what is running, else what failed. */
export function defaultTask(view: RunView): string | undefined {
  return (
    view.currentTasks.find((name) => view.tasks.some((t) => t.name === name)) ??
    view.tasks.find((t) => t.status === "failed")?.name ??
    view.tasks[0]?.name
  );
}

/** The conduit name inside a flow id (`<date>_<uuid8>_<conduit>`). */
function conduitOf(flowId: string): string {
  return flowId.split("_").slice(2).join("_") || flowId;
}

export function RunDetails({ flowId, asked, onTask, waiting, inWorkspace, children }: {
  flowId: string;
  /** The task chosen by the reader; without one the page follows the run. */
  asked?: string;
  onTask: (task: string) => void;
  /** The run waits for an answer that only this page knows about. */
  waiting?: boolean;
  /** The folder and the next steps are already on screen as such. */
  inWorkspace?: boolean;
  /** Shown under the heading, for what can be done with this run. */
  children?: (view: RunView, summary?: Summary) => ReactNode;
}) {
  const { view, task, log, error } = useRunFeed(flowId, (v) => asked ?? (v && defaultTask(v)));
  // The feed keeps the previous flow's map until the new one arrives, so only
  // a view of this flow may ask for (or show) a summary. A run that cannot be
  // loaded asks once too: the answer says where it was looked for.
  const current = view?.flowId === flowId ? view : undefined;
  const revision = current ? summaryRevision(current) : error ? "unloaded" : undefined;
  const summary = useRunSummary(flowId, revision);

  if (error && !view) {
    return (
      <div className="mx-auto flex max-w-[1100px] flex-col gap-3 px-6 py-10" data-testid="run-missing">
        <p className="font-mono text-data text-destructive">Couldn't load run {flowId}: {error}</p>
        <p className="font-mono text-data">
          {summary.error?.includes("404")
            ? summary.error.replace(/^API error 404: /, "")
            : "Check that the link has the whole run id and that this server was started in the project that ran it."}
        </p>
        <p className="font-mono text-label text-muted-foreground">
          The Dashboard lists the runs this server can show.
        </p>
      </div>
    );
  }
  if (!view) {
    return (
      <div className="mx-auto max-w-[1100px] px-6 py-10 font-mono text-data text-muted-foreground">
        Loading run…
      </div>
    );
  }

  const shown = view.displayStatus ?? view.status;
  const status = waiting && shown === "running" ? "needs_input" : shown;
  const running = shown === "running";
  const selected = view.tasks.find((t) => t.name === task);
  const started = view.startedAt ? Date.parse(view.startedAt) : NaN;
  const ended = view.finishedAt ? Date.parse(view.finishedAt) : Date.now();
  const elapsed = ended >= started ? ` · ${fmtMSS(ended - started)}` : "";

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-6 px-6 py-8" data-testid="run-page">
      {view.parentFlowId && (
        <Link
          to={
            `/runs/${encodeURIComponent(view.parentFlowId)}` +
            (view.parentTask ? `?task=${encodeURIComponent(view.parentTask)}` : "")
          }
          title={view.parentFlowId}
          className="-mb-4 self-start font-mono text-data text-primary underline-offset-2 hover:underline"
        >
          ← {conduitOf(view.parentFlowId)}
          {view.parentTask ? ` · ${view.parentTask}` : ""}
        </Link>
      )}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-display text-head">{view.conduitName || view.flowId}</h1>
        <span
          className={`inline-block rounded-full border px-3 py-1 text-label font-medium first-letter:uppercase ${
            STATUS_STYLE[status] ?? "border-border text-muted-foreground"
          }`}
          data-testid="run-status"
        >
          {status === "needs_input" ? "waiting for input" : status}
          {elapsed}
        </span>
        <span className="font-mono text-label text-muted-foreground select-all">{view.flowId}</span>
        {view.runPath && !inWorkspace && (
          <span className="font-mono text-label text-muted-foreground">{view.runPath}</span>
        )}
      </header>
      {current && children?.(current, summary.summary)}

      {current && (
        <RunSummary
          tasks={current.tasks}
          commands={!inWorkspace}
          summary={summary.summary?.status === current.status ? summary.summary : undefined}
          error={summary.error}
          loading={summary.loading || (!!summary.summary && summary.summary.status !== current.status)}
          onRetry={summary.retry}
          onSelectTask={onTask}
        />
      )}

      {view.tasks.length === 0 ? (
        <p className="font-mono text-data text-muted-foreground">This run has no tasks to show yet.</p>
      ) : (
        <RunMap
          tasks={view.tasks}
          current={running ? view.currentTasks : []}
          selected={selected?.name}
          onSelect={onTask}
        />
      )}

      {selected && <TaskLog task={selected} log={log} error={error} live={running} />}
    </div>
  );
}
