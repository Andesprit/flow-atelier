import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { fmtClock } from "@/utils/format";
import { ChevronRight } from "lucide-react";
import { toolLabel } from "@/constants/tools";
import { StepMark } from "@/features/flow/FlowMap";
import { StateIcon } from "@/features/work/ui";
import type { SessionState } from "@/features/work/types";
import { Input } from "@/components/ui/input";
import type { RunTask, TaskLog as TaskLogData, TaskLogLine, TaskLogRound } from "@/types/run";
import { statusLabel } from "./RunMap";

interface Props {
  task: RunTask;
  /** The task's log as the feed last pushed it; undefined until it arrives. */
  log?: TaskLogData;
  error?: string;
  /** The run is still going, so new lines keep arriving. */
  live: boolean;
  /** It waits for the person. */
  asks?: boolean;
}

// Shown in the narrow kind column. Output lines leave it blank so a command's
// output reads like the terminal it came from.
const KIND_LABEL: Record<string, string> = { out: "", err: "err" };

function fmtSeconds(s: number): string {
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(Math.round(s) / 60);
  return `${m}m ${(Math.round(s) % 60).toString().padStart(2, "0")}s`;
}

function roundSummary(round: TaskLogRound): string {
  const took = round.durationSeconds != null ? ` · ${fmtSeconds(round.durationSeconds)}` : "";
  if (round.status === "completed") return `done${took}`;
  if (round.status === "failed") return `failed${took}`;
  return round.status;
}

export function TaskLog({ task, log, error, live, asks }: Props) {
  const [query, setQuery] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [showThoughts, setShowThoughts] = useState(false);
  // Rounds whose open state the reader flipped from the default (last one open).
  const [flipped, setFlipped] = useState<Set<number>>(new Set());

  useEffect(() => {
    setFlipped(new Set());
    setShowThoughts(false);
  }, [task.name]);

  const q = query.trim().toLowerCase();
  const filtering = q !== "" || problemsOnly;
  const keep = (line: TaskLogLine) =>
    (showThoughts || line.kind !== "thought") &&
    (!problemsOnly || line.level !== "info") &&
    (!q || line.text.toLowerCase().includes(q));

  const rounds = log?.rounds ?? [];
  const multi = rounds.length > 1 || (log?.of ?? 1) > 1;
  const hiddenThoughts = showThoughts
    ? 0
    : rounds.reduce((n, r) => n + r.lines.filter((l) => l.kind === "thought").length, 0);
  const shown = rounds
    .map((round, i) => ({ round, isLast: i === rounds.length - 1, lines: round.lines.filter(keep) }))
    .filter((r) => !filtering || r.lines.length > 0);

  const toggle = (iteration: number) =>
    setFlipped((prev) => {
      const next = new Set(prev);
      if (next.has(iteration)) next.delete(iteration);
      else next.add(iteration);
      return next;
    });

  let body;
  if (error) {
    body = <p className="px-4 py-3 text-body text-destructive">Couldn't load this log: {error}</p>;
  } else if (!log) {
    body = <p className="px-4 py-3 text-body text-muted-foreground">Loading…</p>;
  } else if (log.status === "skipped") {
    body = (
      <p className="px-4 py-3 text-body text-muted-foreground">
        Skipped{log.reason ? `: ${log.reason}` : "."}
      </p>
    );
  } else if (rounds.length === 0) {
    body = <p className="px-4 py-3 text-body text-muted-foreground">Not started yet.</p>;
  } else if (filtering && shown.length === 0) {
    body = <p className="px-4 py-3 text-body text-muted-foreground">Nothing matches.</p>;
  } else {
    body = shown.map(({ round, isLast, lines }) => {
      const open = filtering || !multi || isLast !== flipped.has(round.iteration);
      const problems = round.lines.filter((l) => l.level !== "info").length;
      return (
        <div key={round.iteration} data-testid={`task-log-round-${round.iteration}`}>
          {multi && (
            <div className="flex items-center hover:bg-muted/40">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => toggle(round.iteration)}
                className="flex min-h-9 flex-1 items-center gap-2 px-4 py-1 text-left text-body pointer-coarse:min-h-11"
              >
                <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
                <StateIcon state={ROUND[round.status] ?? "ended"} />
                <span className={cn(isLast && "font-semibold")}>Round {round.iteration}</span>
                <span className="text-muted-foreground">
                  {roundSummary(round)}
                  {problems > 0 && round.status !== "failed"
                    ? ` · ${problems} ${problems === 1 ? "warning" : "warnings"}`
                    : ""}
                </span>
              </button>
              {round.childFlowId && <SubRunLink flowId={round.childFlowId} />}
            </div>
          )}
          {open && (
            <div className={cn(multi && "ml-9 border-l-2 border-border")}>
              {!multi && round.childFlowId && <SubRunLink flowId={round.childFlowId} />}
              {lines.map((line, i) => (
                <LogLine key={i} line={line} />
              ))}
              {round.status === "running" && lines.length === 0 && (
                <p className="px-4 py-1.5 text-body text-muted-foreground">
                  {task.tool === "tool:hitl"
                    ? "It waits for your answer, in the place where the run was started."
                    : task.tool === "tool:bash"
                    ? "Running. Nothing printed yet."
                    : task.tool === "tool:conduit"
                      ? "Running as a run of its own. Open it to follow each step."
                      : "Working. Actions show here as they happen."}
                </p>
              )}
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <section
      aria-label={`${task.name} log`}
      className="overflow-hidden rounded-md border border-border bg-card"
      data-testid="task-log"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
        <StepMark tool={task.tool} />
        <div className="min-w-0 flex-1 basis-40">
          <h2 className="truncate text-item font-semibold leading-tight">{task.name}</h2>
          <p className="truncate text-label leading-tight text-muted-foreground">
            {[task.tool && toolLabel(task.tool), asks && task.tool === "tool:hitl" && task.status === "running" ? "Needs you" : statusLabel(task)].filter(Boolean).join(" · ")}
          </p>
        </div>
        {live && task.status === "running" && (
          <span className="flex items-center gap-1.5 text-label font-medium text-flow">
            <span className="size-2 rounded-full bg-flow motion-safe:animate-pulse" />
            Live
          </span>
        )}
        <Input
          aria-label="Search this log"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-40 text-body"
        />
        <label className="flex min-h-8 cursor-pointer items-center gap-1.5 text-body text-muted-foreground">
          <input
            type="checkbox"
            checked={problemsOnly}
            onChange={(e) => setProblemsOnly(e.target.checked)}
          />
          Problems only
        </label>
      </div>
      <div className="py-2">{body}</div>
      {hiddenThoughts > 0 && (
        <div className="border-t border-border px-4 py-2 text-body text-muted-foreground">
          {hiddenThoughts} {hiddenThoughts === 1 ? "thought" : "thoughts"} hidden.{" "}
          <button
            type="button"
            onClick={() => setShowThoughts(true)}
            className="text-primary underline-offset-2 hover:underline"
          >
            Show them
          </button>
        </div>
      )}
    </section>
  );
}

function SubRunLink({ flowId }: { flowId: string }) {
  return (
    <Link
      to={`/runs/${encodeURIComponent(flowId)}`}
      title={flowId}
      className="inline-block shrink-0 px-4 py-1.5 text-body text-primary underline-offset-2 hover:underline"
    >
      Open this run →
    </Link>
  );
}

const ROUND: Record<string, SessionState> = { completed: "done", failed: "failed", running: "working" };

function LogLine({ line }: { line: TaskLogLine }) {
  const at = line.at ? Date.parse(line.at) : NaN;
  const said = line.kind === "said";
  return (
    <div
      className={cn(
        "grid grid-cols-[8px_64px_40px_minmax(0,1fr)] items-baseline gap-x-2 px-4 py-0.5 font-mono",
        line.level === "error" && "bg-destructive/10",
        line.level === "warn" && "bg-warning/10",
      ) + " text-label leading-relaxed"}
    >
      <span
        aria-hidden="true"
        className={cn(
          "h-2 w-2 self-center rounded-[2px]",
          line.level === "error" && "bg-destructive",
          line.level === "warn" && "bg-warning",
        )}
      />
      <span className="text-muted-foreground">{Number.isNaN(at) ? "" : fmtClock(at)}</span>
      <span className="text-muted-foreground">{KIND_LABEL[line.kind] ?? line.kind}</span>
      <span
        className={cn(
          "min-w-0 whitespace-pre-wrap break-words",
          said && "font-sans text-body",
          (line.kind === "done" || line.kind === "prompt") && "text-muted-foreground",
          line.kind === "thought" && "italic text-muted-foreground",
        )}
      >
        {line.text}
      </span>
    </div>
  );
}
