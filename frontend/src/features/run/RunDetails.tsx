import { useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { fmtMSS } from "@/utils/format";
import type { RunSummary as Summary, RunView } from "@/types/run";
import { useRunFeed } from "./feed";
import { RunMap } from "./RunMap";
import { RunState } from "./states";
import { RunSummary } from "./RunSummary";
import { summaryRevision, useRunSummary } from "./summary";
import { TaskLog } from "./TaskLog";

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
  const logRef = useRef<HTMLDivElement>(null);

  if (error && !view) {
    return (
      <div className="mx-auto grid max-w-[720px] gap-2 px-6 py-10 text-body" data-testid="run-missing">
        <p className="break-words font-medium text-destructive">Couldn't load run {flowId}: {error}</p>
        <p>
          {summary.error?.includes("404")
            ? summary.error.replace(/^API error 404: /, "")
            : "Check that the link has the whole run id and that this server was started in the project that ran it."}
        </p>
        <p className="text-muted-foreground">The Dashboard lists the runs this server can show.</p>
      </div>
    );
  }
  if (!view) return <p role="status" className="px-6 py-10 text-body text-muted-foreground">Loading run…</p>;

  const shown = view.displayStatus ?? view.status;
  // A question that runs is one that waits for the person.
  const asks = waiting || view.tasks.some((t) => t.tool === "tool:hitl" && view.currentTasks.includes(t.name));
  const status = asks && shown === "running" ? "needs_input" : shown;
  const running = shown === "running" || shown === "needs_input";
  const selected = view.tasks.find((t) => t.name === task);
  const started = view.startedAt ? Date.parse(view.startedAt) : NaN;
  const ended = view.finishedAt ? Date.parse(view.finishedAt) : Date.now();
  const elapsed = ended >= started ? ` · ${fmtMSS(ended - started)}` : "";

  const pick = (name: string) => {
    onTask(name);
    // Its log is beside the drawing, but under a long result.
    const top = logRef.current?.getBoundingClientRect().top ?? 0;
    if (top < 0 || top > window.innerHeight * 0.7) logRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };

  return (
    <div className="@container" data-testid="run-page">
      <div className="mx-auto max-w-[1200px] px-4 py-6 @3xl:px-8">
        {(!inWorkspace || view.parentFlowId) && (
          <header className="mb-6">
            {view.parentFlowId && (
              <Link
                to={
                  `/runs/${encodeURIComponent(view.parentFlowId)}` +
                  (view.parentTask ? `?task=${encodeURIComponent(view.parentTask)}` : "")
                }
                title={view.parentFlowId}
                className="mb-1 inline-block text-body text-primary underline-offset-2 hover:underline"
              >
                ← {conduitOf(view.parentFlowId)}
                {view.parentTask ? ` · ${view.parentTask}` : ""}
              </Link>
            )}
            {!inWorkspace && <>
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <h1 className="text-head font-semibold">{view.conduitName || view.flowId}</h1>
                <RunState status={status} after={elapsed} testId="run-status" className="text-body font-medium" />
              </div>
              <p className="mt-0.5 flex flex-wrap gap-x-4 break-all text-label text-muted-foreground">
                {view.runPath && <span>{view.runPath}</span>}
                <span className="select-all">{view.flowId}</span>
              </p>
            </>}
          </header>
        )}
        {current && children?.(current, summary.summary)}

        {/* Side by side where there is room: the drawing stays in sight while the log is read. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-6 @3xl:grid-cols-[fit-content(46%)_minmax(0,1fr)] @3xl:grid-rows-[auto_1fr]">
          {current && (
            <div className="min-w-0 @3xl:col-start-2 empty:hidden">
              <RunSummary
                tasks={current.tasks}
                commands={!inWorkspace}
                summary={summary.summary?.status === current.status ? summary.summary : undefined}
                error={summary.error}
                loading={summary.loading || (!!summary.summary && summary.summary.status !== current.status)}
                onRetry={summary.retry}
                onSelectTask={pick}
              />
            </div>
          )}

          <div className="min-w-0 @max-3xl:order-first @3xl:col-start-1 @3xl:row-span-2 @3xl:row-start-1">
            {view.tasks.length === 0 ? (
              <p className="text-body text-muted-foreground">This run has no steps to show yet.</p>
            ) : (
              <div className="@3xl:sticky @3xl:top-4 @3xl:max-h-[calc(100dvh-6rem)] @3xl:overflow-y-auto">
                <RunMap tasks={view.tasks} current={running ? view.currentTasks : []} waiting={status === "needs_input"} selected={selected?.name} onSelect={pick} />
              </div>
            )}
          </div>

          {selected && <div ref={logRef} className="min-w-0 scroll-mt-4 @3xl:col-start-2"><TaskLog task={selected} log={log} error={error} live={running && status !== "needs_input"} asks={asks} /></div>}
        </div>
      </div>
    </div>
  );
}
