import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { TEXT } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Row, type Line, type Mark } from "@/features/work/Line";
import { RunState, runLabel } from "@/features/run/states";
import { took } from "@/features/work/ui";
import { cn } from "@/lib/cn";
import { CopyButton } from "@/components/CopyButton";
import { fmtClock, fmtDuration, logsToText } from "@/utils/format";
import { ChevronRight } from "lucide-react";
import type { LogEntry, HitlRequest, FlowTaskStatus } from "@/types/task";
import type { Conduit } from "@/types/conduit";
import type { AgentInputRequest, LiveRun } from "@/hooks/useConduit";

export interface FlowDrawerTask {
  name: string;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  tool?: string;
  childFlowId?: string;
  durationMs?: number;
}

export interface FlowDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  badge?: string;
  /** Shown with a copy button: it is what `atelier logs/status/stop <id>` take. */
  flowId?: string;
  tasks?: FlowDrawerTask[];
  logLines?: LogEntry[];
  startedAt?: number;
  duration?: number;
  hitl?: HitlRequest;
  hitlResponses?: string[];
  onRespondToHitl?: (answers: Record<string, string>) => void;
  /**
   * Interactive harness turns awaiting a reply — separate from `hitl`. May
   * include turns from nested child flows, so the handler is given the whole
   * request: only it knows which flow to send the answer back to.
   */
  agentInputs?: AgentInputRequest[];
  onAnswerAgentInput?: (request: AgentInputRequest, answer: string) => void;
  onCancel?: () => void;
  onResume?: () => void;
  onRemove?: () => void;
  /** Start a fresh run with the same conduit, inputs and working directory. */
  onRunAgain?: () => void;
  /** What the run was started with; shown so two runs of one conduit can be told apart. */
  inputs?: Record<string, string>;
  runPath?: string;
  onOpenPath?: () => void;
  hideCancel?: boolean;
  childRuns?: LiveRun[];
}

/** Extract per-task durations from log markers (▸ start → ✓/✗ end). */
export function computeTaskDurations(
  logLines: LogEntry[] | undefined,
  taskNames: string[],
): Map<string, number> {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  for (const line of logLines ?? []) {
    if (!line.task) continue;
    if (line.text.startsWith("▸ ")) starts.set(line.task, line.t);
    else if (line.text.startsWith("✓ ") || line.text.startsWith("✗ ")) ends.set(line.task, line.t);
  }
  const now = Date.now();
  const result = new Map<string, number>();
  for (const name of taskNames) {
    const start = starts.get(name);
    if (start == null) continue;
    const end = ends.get(name);
    result.set(name, (end ?? now) - start);
  }
  return result;
}

/**
 * Reconstruct nested child-run data from a parent's flat log entries.
 * Uses conduit definitions to identify which tasks belong to sub-conduits
 * and partitions the parent's flat logs accordingly.
 */
export function buildChildRunsFromLogs(
  flowLogs: LogEntry[],
  parentConduitDef: Conduit | undefined,
  allConduits: Conduit[],
  parentFlowId: string,
): LiveRun[] {
  if (!parentConduitDef) return [];

  const subConduitTasks = parentConduitDef.tasks.filter(
    (st) => st.tool === "tool:conduit",
  );

  return subConduitTasks.flatMap((st) => {
    const childConduit = allConduits.find((c) => c.name === st.task);
    if (!childConduit) return [];

    const childTaskNames = new Set(childConduit.tasks.map((t) => t.name));
    const childLogLines = flowLogs.filter(
      (l) => l.task && childTaskNames.has(l.task),
    );

    const taskStatuses: Record<string, FlowTaskStatus> = {};
    for (const ct of childConduit.tasks) {
      taskStatuses[ct.name] = statusFromMarkers(childLogLines, ct.name, true);
    }

    const allDone = Object.values(taskStatuses).every((s) => s === "done");

    return [
      {
        flowId: `prior-child:${st.name}`,
        conduitName: childConduit.name,
        startedAt: childLogLines[0]?.t ?? 0,
        status: (allDone ? "done" : "failed") as LiveRun["status"],
        logLines: childLogLines,
        taskStatuses,
        agentRequests: [],
        runPath: "",
        inputs: {},
        parentFlowId,
        parentTask: st.name,
      },
    ];
  });
}

/** Derive a task's status from its log markers. */
export function statusFromMarkers(logs: LogEntry[], taskName: string, flowDone = false): FlowTaskStatus {
  const markers = logs.filter((l) => l.task === taskName);
  if (markers.some((l) => l.text.startsWith("✓ "))) return "done";
  if (markers.some((l) => l.text.startsWith("✗ "))) return "failed";
  if (markers.some((l) => l.text.startsWith("▸ "))) return "running";
  return flowDone ? "skipped" : "pending";
}

export function FlowDrawer({
  open,
  onClose,
  title,
  subtitle,
  badge,
  flowId,
  tasks,
  logLines,
  startedAt,
  duration,
  hitl,
  hitlResponses,
  onRespondToHitl,
  agentInputs,
  onAnswerAgentInput,
  onCancel,
  onResume,
  onRemove,
  onRunAgain,
  inputs,
  runPath,
  onOpenPath,
  hideCancel,
  childRuns,
}: FlowDrawerProps) {
  const hasLogs = (logLines?.length ?? 0) > 0;
  // Its question is in here even when the page that opened it says only that it runs.
  const asks = !!hitl || !!agentInputs?.length;
  const going = badge === "running" || badge === "waiting" || badge === "in_progress";
  const status = !badge ? undefined : going ? (asks ? "waiting" : badge === "in_progress" ? "running" : badge) : badge;

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 sm:max-w-[520px]"
        data-testid="flow-drawer"
      >
        <SheetHeader className="px-6 py-4 pr-12">
          <SheetTitle className="truncate text-panel font-semibold leading-tight">{title}</SheetTitle>
          {subtitle && subtitle !== title && <SheetDescription className="line-clamp-2 text-label">{subtitle}</SheetDescription>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 empty:hidden">
            {status && <RunState status={status} testId="flow-drawer-badge" className="text-body font-medium" after={duration ? ` · ${took(duration / 1000)}` : undefined} />}
            {flowId && (
              // A new tab, so the controls of this run stay where they are.
              <a
                href={`/runs/${encodeURIComponent(flowId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="-mr-6 ml-auto text-body text-primary underline-offset-2 hover:underline"
                data-testid="flow-drawer-open-run"
              >
                Open run page
              </a>
            )}
          </div>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 px-6 py-5">
            {/* What needs the person comes first. */}
            {hitl && <HitlSection hitl={hitl} responses={hitlResponses} onRespond={onRespondToHitl} />}
            {agentInputs?.map((req) => (
              // Keyed by request id, so a new turn mounts a fresh, empty box and
              // an answered one takes its draft away with it.
              <AgentInputSection
                key={req.requestId}
                agentInput={req}
                onAnswer={
                  onAnswerAgentInput
                    ? (answer) => onAnswerAgentInput(req, answer)
                    : undefined
                }
              />
            ))}

            {!!tasks?.length && <Steps tasks={tasks} logLines={logLines} childRuns={childRuns} asks={asks} />}
            <StartedWith runPath={runPath} inputs={inputs} />
            {hasLogs ? <LogsSection logLines={logLines!} startedAt={startedAt} duration={duration} />
              : !tasks?.length && <p className="text-body text-muted-foreground">There is nothing to show of this run yet.</p>}

            {(flowId || hasLogs || onOpenPath) && (
              <div className="grid gap-2 border-t border-border pt-4">
                {flowId && <p className="truncate text-label text-muted-foreground select-all" title={flowId} data-testid="flow-drawer-id">{flowId}</p>}
                <div className="flex flex-wrap gap-2">
                  {flowId && <CopyButton label="Copy id" getText={() => flowId} testId="flow-drawer-copy-id" />}
                  {hasLogs && <CopyButton label="Copy logs" getText={() => logsToText(logLines ?? [])} testId="flow-drawer-copy-logs" />}
                  {onOpenPath && <Button variant="outline" size="sm" className="text-label" onClick={onOpenPath} data-testid="flow-drawer-open-path">Open folder</Button>}
                </div>
              </div>
            )}
          </div>
        </ScrollArea>

        <div className="flex items-center justify-end gap-2 border-t border-border px-6 py-3 empty:hidden">
          {onRemove && (
            <Button
              variant="ghost"
              size="sm"
              data-testid="drawer-remove-button"
              onClick={() => {
                onRemove();
                onClose();
              }}
              className="text-muted-foreground hover:text-destructive"
            >
              Remove
            </Button>
          )}
          {onCancel && !hideCancel && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onCancel();
                onClose();
              }}
            >
              Stop
            </Button>
          )}
          {onRunAgain && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onRunAgain();
                onClose();
              }}
              data-testid="drawer-run-again-button"
            >
              Run again
            </Button>
          )}
          {onResume && (
            <Button
              size="sm"
              onClick={() => {
                onResume();
                onClose();
              }}
              data-testid="drawer-resume-button"
            >
              Continue
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/* ── What the run was started with ───────────────────────────────────────── */

/**
 * The working directory and input values a run was given. Two runs of one
 * conduit are otherwise identical in the list and the drawer, and the path is
 * what a developer needs to `cd` to the run. Values are selectable.
 */
function StartedWith({
  runPath,
  inputs,
}: {
  runPath?: string;
  inputs?: Record<string, string>;
}) {
  const entries = Object.entries(inputs ?? {});
  if (!runPath && entries.length === 0) return null;

  return (
    <section data-testid="flow-drawer-started-with">
      <h3 className={PART}>Started with</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body">
        {entries.map(([name, value]) => (
          <Fragment key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="whitespace-pre-wrap break-words select-all">{value}</dd>
          </Fragment>
        ))}
        {runPath && (
          <>
            <dt className="text-muted-foreground">Folder</dt>
            <dd className="break-all select-all">{runPath}</dd>
          </>
        )}
      </dl>
    </section>
  );
}

const PART = "mb-2 text-label font-semibold";
const LOG = "overflow-auto rounded-sm bg-field px-3 py-2 font-mono text-mini leading-relaxed text-muted-foreground";

/* ── The steps on their line ──────────────────────────────────────────────── */

const MARKS: Record<FlowTaskStatus, Mark> = { done: "done", running: "work", failed: "fail", skipped: "wait", pending: "wait" };
const LINES: Record<FlowTaskStatus, Line> = { done: "full", running: "half", failed: "half", skipped: "wait", pending: "wait" };

function byTask(logLines?: LogEntry[]): Map<string, LogEntry[]> {
  const map = new Map<string, LogEntry[]>();
  for (const line of logLines ?? []) {
    if (line.task) map.set(line.task, [...(map.get(line.task) ?? []), line]);
  }
  return map;
}

/** The steps of a run in their order, each with its log and the steps of the run inside it. */
function Steps({ tasks, logLines, childRuns, asks, within }: {
  tasks: FlowDrawerTask[];
  logLines?: LogEntry[];
  childRuns?: LiveRun[];
  asks?: boolean;
  /** The workflow these are part of, when a step of another run started it. */
  within?: string;
}) {
  const logs = useMemo(() => byTask(logLines), [logLines]);
  // What works is open, until the person closes it.
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const running = tasks.filter((t) => t.status === "running");

  return (
    <section className={within ? undefined : "flow-steps"}>
      <h3 className={within ? "mb-1 text-label text-muted-foreground" : PART}>{within ?? "Steps"}</h3>
      <ul className="flow-room flow-tight">
        {tasks.map((st, index) => {
          const child = st.childFlowId ? childRuns?.find((run) => run.parentTask === st.name) : undefined;
          const lines = logs.get(st.name);
          const inside = !!child || !!lines?.length;
          const open = inside && (chosen[st.name] ?? st.status === "running");
          const waits = asks && st.status === "running" && (running.length === 1 || st.tool === "tool:hitl");
          const word = waits ? "Needs you" : st.status === "done" ? "" : runLabel(st.status);
          const last = index === tasks.length - 1;
          return (
            <Row as="li" key={st.name} mark={waits ? "ask" : MARKS[st.status]} label={waits ? "Needs you" : runLabel(st.status)}
              line={last ? (st.status === "done" ? "end" : "none") : LINES[st.status]} className={cn(!last && "pb-1.5")}>
              <button type="button" aria-expanded={inside ? open : undefined} disabled={!inside} onClick={() => setChosen((prev) => ({ ...prev, [st.name]: !open }))}
                className="-ml-2 flex min-h-9 w-[calc(100%+0.5rem)] items-center gap-2 rounded-sm px-2 text-left text-body transition-colors enabled:hover:bg-muted pointer-coarse:min-h-12">
                <span className={cn("min-w-0 flex-1 truncate font-medium", (st.status === "pending" || st.status === "skipped") && "font-normal text-muted-foreground")}>{st.name}</span>
                <span className={cn("shrink-0 text-label tabular-nums text-muted-foreground", st.status === "failed" && "text-destructive")}>
                  {[word, st.durationMs != null && took(st.durationMs / 1000)].filter(Boolean).join(" · ")}
                </span>
                <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90", !inside && "invisible")} aria-hidden />
              </button>
              {open && (child ? (
                <div className="pt-1 pb-2"><Steps within={child.conduitName} logLines={child.logLines} tasks={stepsOf(child)} /></div>
              ) : (
                <LogLines lines={lines!} testId={within ? "child-task-logs" : "task-logs"} className={cn("mb-2 max-h-[200px]", LOG)} />
              ))}
            </Row>
          );
        })}
      </ul>
    </section>
  );
}

function stepsOf(run: LiveRun): FlowDrawerTask[] {
  const names = Object.keys(run.taskStatuses);
  const durations = computeTaskDurations(run.logLines, names);
  return names.map((name) => ({ name, status: run.taskStatuses[name], durationMs: durations.get(name) }));
}

/* ── Log box ──────────────────────────────────────────────────────────────── */

// How close to the bottom (px) still counts as "at the tail". Absorbs the
// sub-pixel scrollTop browsers report under zoom.
const TAIL_SLACK_PX = 4;

/**
 * One scrollable box of log lines that follows its own tail, like a terminal:
 * a new line scrolls it to the bottom, unless the reader has scrolled up, in
 * which case it stays put until they scroll back down. Each box owns its pin,
 * so two tasks streaming at once (max_concurrency > 1) follow independently.
 */
function LogLines({
  lines,
  className,
  testId,
}: {
  lines: LogEntry[];
  className: string;
  testId: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  return (
    <div
      ref={ref}
      data-testid={testId}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= TAIL_SLACK_PX;
      }}
      className={className}
    >
      {lines.map((line, i) => (
        <div
          key={i}
          className={cn(
            "whitespace-pre-wrap break-all",
            line.level === "ok" && "text-[color:var(--color-ok)]",
            line.level === "acc" && "text-primary",
            line.level === "err" && "text-destructive",
          )}
        >
          <span className="text-muted-foreground">
            {fmtClock(line.t)}{" "}
          </span>
          {line.text}
        </div>
      ))}
    </div>
  );
}

/* ── Flat logs box showing global / marker lines only ──────────────────────── */

const MARKER_RE = /^[▸✓✗]/;

function LogsSection({
  logLines,
  startedAt,
  duration,
}: {
  logLines: LogEntry[];
  startedAt?: number;
  duration?: number;
}) {
  // Show only: untagged lines (flow started/complete) and task start/end markers
  const globalLines = useMemo(
    () => logLines.filter((l) => !l.task || MARKER_RE.test(l.text)),
    [logLines],
  );

  if (globalLines.length === 0) return null;

  return (
    <section>
      <h3 className={PART}>
        What happened
        {startedAt && <span className="ml-2 font-normal text-muted-foreground">{fmtDuration(duration ?? Date.now() - startedAt)}</span>}
      </h3>
      <LogLines lines={globalLines} testId="drawer-logs" className={cn("max-h-[260px]", LOG)} />
    </section>
  );
}

/* ── Interactive agent turn ───────────────────────────────────────────────── */

/**
 * Reply box for one interactive harness task. The agent is parked mid-session
 * waiting on this one answer, so it's a single free-form field — no named
 * inputs, and none of the HITL form's state.
 *
 * The caller keys this by request id, which is what resets the draft between
 * turns. The text is deliberately left alone on submit: if the send fails the
 * prompt stays up, and retyping the answer would be the user's punishment.
 */
export function AgentInputSection({
  agentInput,
  onAnswer,
}: {
  agentInput: AgentInputRequest;
  onAnswer?: (answer: string) => void;
}) {
  const [value, setValue] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const answer = value.trim();
    if (!answer) return;
    onAnswer?.(answer);
  };

  return (
    <section className={ASK} data-testid="agent-input">
      <div className="text-label text-muted-foreground">{agentInput.taskName ? `${agentInput.taskName} asks you` : "An agent asks you"}</div>
      <div className="mt-0.5 whitespace-pre-wrap break-words text-item font-semibold">{agentInput.prompt}</div>
      <form onSubmit={submit} className="mt-2.5 grid gap-2">
        <textarea
          data-testid="agent-input-field"
          aria-label="Reply to the agent"
          rows={2}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Type your reply"
          className={TEXT}
        />
        <Button type="submit" size="sm" className="justify-self-start" data-testid="agent-input-submit">Send reply</Button>
      </form>
    </section>
  );
}

const ASK = "rounded-md bg-ask p-4";

/* ── HITL form ────────────────────────────────────────────────────────────── */

export function HitlSection({
  hitl,
  responses,
  onRespond,
}: {
  hitl: HitlRequest;
  responses?: string[];
  onRespond?: (answers: Record<string, string>) => void;
}) {
  const fields: { name: string; description: string }[] =
    hitl.inputs && hitl.inputs.length > 0
      ? hitl.inputs
      : [{ name: "response", description: hitl.comment || "Your response" }];

  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[]>([]);

  // Start empty for a new question only. Submitting leaves the draft alone: a
  // sent answer removes the question, and a refused one keeps what was typed.
  const questionKey = hitl.key ?? hitl.taskName;
  const [shownKey, setShownKey] = useState(questionKey);
  if (shownKey !== questionKey) {
    setShownKey(questionKey);
    setValues({});
    setErrors([]);
  }

  // The server ends the question of an approval with what counts as a yes.
  const approval = fields.length === 1 && / \[y or yes.*\]$/.test(fields[0].description);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed: Record<string, string> = {};
    const empty: string[] = [];
    for (const f of fields) {
      const v = (values[f.name] ?? "").trim();
      if (!v) { empty.push(f.name); continue; }
      trimmed[f.name] = v;
    }
    if (empty.length > 0) {
      setErrors(empty);
      return;
    }
    setErrors([]);
    onRespond?.(trimmed);
  };

  return (
    <section className={ASK}>
      <div className="text-label text-muted-foreground">{hitl.taskName ? `${hitl.taskName} asks you` : "The run asks you"}</div>
      {responses?.map((r, i) => <div key={i} className="mt-2 rounded-sm bg-background px-3 py-1.5 text-body">{r}</div>)}
      {onRespond && approval ? (
        <>
          <div className="mt-1 whitespace-pre-wrap break-words text-item font-semibold">{fields[0].description.replace(/ \[y or yes.*\]$/, "")}</div>
          <div className="mt-3 flex gap-2">
            <Button type="button" size="sm" onClick={() => onRespond({ [fields[0].name]: "yes" })}>Approve</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onRespond({ [fields[0].name]: "no" })}>Reject</Button>
          </div>
        </>
      ) : onRespond && (
        <form onSubmit={submit} className="mt-1 grid gap-3">
          {fields.map((f) => {
            const isError = errors.includes(f.name);
            return (
              <div key={f.name}>
                <div className="whitespace-pre-wrap break-words text-item font-semibold">{f.description}</div>
                <label htmlFor={`hitl-${f.name}`} className={cn("mt-1.5 mb-1 block text-label text-muted-foreground", f.name === "response" && "sr-only")}>
                  {f.name}
                </label>
                <Input
                  id={`hitl-${f.name}`}
                  value={values[f.name] ?? ""}
                  aria-invalid={isError}
                  onChange={(e) => {
                    setValues((v) => ({ ...v, [f.name]: e.target.value }));
                    if (isError) setErrors((prev) => prev.filter((n) => n !== f.name));
                  }}
                  placeholder="Type your answer"
                />
                {isError && <div className="mt-1 text-label text-destructive">{f.name} is required</div>}
              </div>
            );
          })}
          <Button type="submit" size="sm" className="justify-self-start">Answer</Button>
        </form>
      )}
    </section>
  );
}
