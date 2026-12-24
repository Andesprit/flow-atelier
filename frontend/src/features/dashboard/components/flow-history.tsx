import { useLaunchPreview } from "./launch-preview";
import { useState, useMemo, useEffect } from "react";
import { toast } from "sonner";
import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import { fetchFlows, fetchFlowLogs } from "@/services/conduits";
import { openPath } from "@/services/api/conduits";
import { HistRow, type Row } from "./hist-row";
import { ScheduledJobs } from "./scheduled-jobs";
import { FlowDrawer, type FlowDrawerTask, computeTaskDurations, buildChildRunsFromLogs, statusFromMarkers } from "@/components/FlowDrawer";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ScheduledJob } from "@/types/schedule";
import type { LogEntry } from "@/types/task";
import type { PriorFlow } from "@/types/flow";
import { waitingFlowIds, type LiveRun } from "@/hooks/useConduit";

const SORTS = {
  new: { label: "Newest first", by: (a: Row, b: Row) => b.startedAt - a.startedAt },
  old: { label: "Oldest first", by: (a: Row, b: Row) => a.startedAt - b.startedAt },
  long: { label: "Longest first", by: (a: Row, b: Row) => (b.duration ?? 0) - (a.duration ?? 0) },
  name: { label: "By name", by: (a: Row, b: Row) => a.conduit.localeCompare(b.conduit) },
  state: { label: "By state", by: (a: Row, b: Row) => a.state.localeCompare(b.state) },
};

type Tab = "flows" | "scheduled";

interface Props {
  scheduledJobs?: ScheduledJob[];
  onDeleteJob?: (id: string) => void;
  onAddSchedule?: () => void;
  refreshKey?: number;
  /** Flow to reveal as soon as it starts, so a run is watchable immediately. */
  autoOpenFlowId?: string;
  /** Changes when the same run is asked for again, so a closed drawer reopens. */
  autoOpenKey?: string;
  /** Live runs from the current dashboard session. */
  liveRuns: LiveRun[];
  onRespondToHitl?: (flowId: string, answers: Record<string, string>) => void;
  onAnswerAgentInput?: (flowId: string, requestId: string, answer: string) => void;
  onCancelRun?: (flowId: string) => void;
  onResumeRun?: (flowId: string, conduitName?: string) => void;
  /** Start a fresh run of a finished one, with the same inputs and working directory. */
  onRunAgain?: (conduitName: string, inputs: Record<string, string>, runPath: string, digest?: string) => void;
}

export function FlowHistory({
  scheduledJobs = [],
  onDeleteJob,
  onAddSchedule,
  refreshKey,
  autoOpenFlowId,
  autoOpenKey,
  liveRuns,
  onRespondToHitl,
  onAnswerAgentInput,
  onCancelRun,
  onResumeRun,
  onRunAgain,
}: Props) {
  const [activeTab, setActiveTab] = useState<Tab>("flows");
  const [selectedFlowId, setSelectedFlowId] = useState<string | undefined>();
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [pendingCancelFlowId, setPendingCancelFlowId] = useState<string | undefined>();
  const [project, setProject] = useState("all");
  const [priorFlows, setPriorFlows] = useState<PriorFlow[]>([]);
  const [sort, setSort] = useState<keyof typeof SORTS>("new");
  const { conduits } = useConduits();

  // Reveal a freshly started run without stealing focus from a drawer the user
  // already opened. Keyed on the id and request key, so re-renders never
  // re-open a closed one.
  useEffect(() => {
    if (autoOpenFlowId) {
      setActiveTab("flows");
      setSelectedFlowId(autoOpenFlowId);
    }
  }, [autoOpenFlowId, autoOpenKey]);

  useEffect(() => {
    let ignore = false;
    fetchFlows()
      .then((flows) => {
        if (!ignore) setPriorFlows(flows);
      })
      .catch(() => {
        if (!ignore) toast.error("Failed to load runs");
      });
    return () => {
      ignore = true;
    };
  }, [refreshKey]);

  // ── Row list ──────────────────────────────────────────────────────────────

  const waiting = useMemo(() => waitingFlowIds(liveRuns), [liveRuns]);

  const liveRows: Row[] = useMemo(
    () =>
      liveRuns
        .filter((r) => !r.parentFlowId)
        .map((r) => ({
          flowId: r.flowId,
          conduit: r.conduitName,
          startedAt: r.startedAt,
          duration:
            r.status === "running"
              ? Date.now() - r.startedAt
              : (r.logLines[r.logLines.length - 1]?.t ?? Date.now()) - r.startedAt,
          state: r.status === "running" && waiting.has(r.flowId) ? "waiting" : r.status,
        })),
    [liveRuns, waiting],
  );

  // Dedup: exclude prior rows whose flowId matches a live run (exact match only).
  const liveFlowIds = useMemo(
    () => new Set(liveRuns.map((r) => r.flowId)),
    [liveRuns],
  );

  const priorRows: Row[] = useMemo(
    () =>
      priorFlows
        .filter((p) => !liveFlowIds.has(p.flowId))
        .map((p) => {
          const isTask = p.conduitName.startsWith("task__");
          return {
            flowId: p.flowId,
            conduit: isTask ? p.conduitName.slice(6) : p.conduitName,
            startedAt: p.startedAt,
            duration: p.duration ?? 0,
            state: p.status,
          };
        }),
    [priorFlows, liveFlowIds],
  );

  const projectByFlow = useMemo(() => {
    const paths = new Map(liveRuns.filter(r => !r.parentFlowId).map(r => [r.flowId, r.runPath]));
    for (const run of priorFlows) {
      if (run.project) paths.set(run.flowId, run.project);
    }
    return paths;
  }, [liveRuns, priorFlows]);
  const projects = [...new Set(projectByFlow.values())].filter(Boolean).sort();

  const rows = useMemo(
    () => [...liveRows, ...priorRows]
      .filter(row => project === "all" || projectByFlow.get(row.flowId) === project)
      .sort(SORTS[sort].by),
    [liveRows, priorRows, sort, project, projectByFlow],
  );

  const selectedRow = rows.find((r) => r.flowId === selectedFlowId);

  // ── Drawer data source ────────────────────────────────────────────────────

  // Selected live run (or undefined if it's a historical flow).
  // No sticky name needed — liveRuns persists the data until evicted.
  const selectedLiveRun = useMemo(
    () => (selectedFlowId ? liveRuns.find((r) => r.flowId === selectedFlowId) : undefined),
    [liveRuns, selectedFlowId],
  );

  const priorFlow = selectedFlowId
    ? priorFlows.find((p) => p.flowId === selectedFlowId)
    : undefined;

  const [flowLogs, setFlowLogs] = useState<LogEntry[]>([]);
  const [reviewRun, setReviewRun] = useState<typeof selectedLiveRun>();
  const rerun = useLaunchPreview(
    reviewRun && getConduitSync(reviewRun.conduitName, conduits), reviewRun?.runPath ?? "",
  );
  const [priorTasks, setPriorTasks] = useState<FlowDrawerTask[]>([]);
  const [priorRunPath, setPriorRunPath] = useState<string | undefined>();

  useEffect(() => {
    if (selectedFlowId && !selectedLiveRun) {
      let ignore = false;
      fetchFlowLogs(selectedFlowId)
        .then(({ logs, tasks, runPath }) => {
          if (ignore) return;
          setFlowLogs(logs);
          setPriorTasks(tasks as FlowDrawerTask[]);
          setPriorRunPath(runPath);
        })
        .catch(() => {
          if (!ignore) toast.error("Failed to load the run's logs");
        });
      return () => {
        ignore = true;
      };
    } else {
      setFlowLogs([]);
      setPriorTasks([]);
      setPriorRunPath(undefined);
    }
  }, [selectedFlowId, selectedLiveRun]);

  const childRuns = useMemo(
    () => selectedFlowId ? liveRuns.filter(r => r.parentFlowId === selectedFlowId) : [],
    [liveRuns, selectedFlowId],
  );

  // Reconstruct nested child runs from parent's flat log entries + conduit defs
  const priorChildRuns = useMemo<LiveRun[]>(() => {
    if (selectedLiveRun) return [];
    const parentDef = priorFlow
      ? getConduitSync(priorFlow.conduitName, conduits)
      : undefined;
    return buildChildRunsFromLogs(flowLogs, parentDef, conduits, selectedFlowId ?? "");
  }, [selectedLiveRun, priorFlow, conduits, flowLogs, selectedFlowId]);

  const drawerTasks = useMemo<FlowDrawerTask[] | undefined>(() => {
    if (selectedLiveRun) {
      const conduit = getConduitSync(selectedLiveRun.conduitName, conduits);
      const taskNames = (conduit?.tasks ?? []).map((st) => st.name);
      const durations = computeTaskDurations(selectedLiveRun.logLines, taskNames);
      return (conduit?.tasks ?? []).map((st) => {
        const child = childRuns.find(c => c.parentTask === st.name);
        return {
          name: st.name,
          status: selectedLiveRun.taskStatuses[st.name] ?? "pending",
          tool: st.tool,
          childFlowId: child?.flowId,
          durationMs: durations.get(st.name),
        };
      });
    }

    // Prior flow: use conduit definition for nested structure
    if (priorFlow) {
      const conduit = getConduitSync(priorFlow.conduitName, conduits);
      if (conduit && conduit.tasks.length > 0) {
        const taskNames = conduit.tasks.map((st) => st.name);
        const durations = computeTaskDurations(flowLogs, taskNames);
        const childByParentTask = new Map<string, string>();
        for (const cr of priorChildRuns) {
          if (cr.parentTask) childByParentTask.set(cr.parentTask, cr.flowId);
        }
        return conduit.tasks.map((st) => ({
          name: st.name,
          // Only a run that is over has steps it never came to.
          status: statusFromMarkers(flowLogs, st.name, priorFlow.status !== "waiting" && priorFlow.status !== "running"),
          tool: st.tool,
          childFlowId: childByParentTask.get(st.name),
          durationMs: durations.get(st.name),
        }));
      }
    }

    return priorTasks.length > 0 ? priorTasks : undefined;
  }, [selectedLiveRun, conduits, priorTasks, childRuns, priorFlow, flowLogs, priorChildRuns]);

  const priorFlowHitl = useMemo(() => {
    if (!priorFlow || priorFlow.status !== "done") return undefined;
    const hasReviewGate = flowLogs.some(
      (l) => l.text.includes("review_gate") || l.text.includes("awaiting human"),
    );
    if (!hasReviewGate) return undefined;
    return {
      fromTool: "harness:claude-code" as const,
      comment: "Review the generated output before proceeding.",
    };
  }, [priorFlow, flowLogs]);

  const drawerLogs = selectedLiveRun?.logLines
    ?? (selectedFlowId ? flowLogs : undefined);

  const drawerStartedAt = selectedLiveRun?.startedAt ?? priorFlow?.startedAt;
  const drawerHitl = selectedLiveRun?.hitlRequest ?? priorFlowHitl;
  const drawerHideCancel = !selectedLiveRun || selectedLiveRun.status !== "running";

  // A nested conduit's interactive task prompts under its own child flow id, so
  // its request never lands on the selected run. Without the child requests here
  // the reply box is never drawn and that agent stays parked until cancelled.
  const drawerAgentInputs = useMemo(
    () => [
      ...(selectedLiveRun?.agentRequests ?? []),
      ...childRuns.flatMap((c) => c.agentRequests),
    ],
    [selectedLiveRun, childRuns],
  );

  const handleDrawerClose = () => {
    setSelectedFlowId(undefined);
  };

  return (
    <aside data-testid="flow-history" aria-label="Runs">
      <div role="tablist" aria-label="Runs and schedules" className="mb-3 flex gap-5 border-b border-border">
        {([["flows", "Runs", rows.length], ["scheduled", "Scheduled", scheduledJobs.length]] as const).map(([id, label, count]) => (
          <button key={id} type="button" role="tab" aria-selected={activeTab === id} onClick={() => setActiveTab(id)}
            className="-mb-px flex min-h-9 items-baseline gap-1.5 border-b-2 border-transparent pb-2 text-item font-semibold text-muted-foreground transition-colors hover:text-foreground aria-selected:border-flow aria-selected:text-foreground pointer-coarse:min-h-11">
            {label}<span className="text-label font-normal tabular-nums text-muted-foreground">{count}</span>
          </button>
        ))}
      </div>

      {activeTab === "scheduled" ? <ScheduledJobs jobs={scheduledJobs} onDelete={onDeleteJob} onAdd={onAddSchedule} /> : (
        <>
          {projects.length > 0 && (
            <div className="mb-2 flex gap-2">
              <Select value={project} onValueChange={setProject}>
                <SelectTrigger aria-label="Filter by project" className="h-8 min-w-0 flex-1 pointer-coarse:h-10 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All projects</SelectItem>
                  {projects.map(path => <SelectItem key={path} value={path}>{path}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={sort} onValueChange={(by) => setSort(by as keyof typeof SORTS)}>
                <SelectTrigger aria-label="Order" className="h-8 w-auto shrink-0 pointer-coarse:h-10"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(SORTS).map(([id, { label }]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {rows.length === 0 ? <p className="py-6 text-body text-muted-foreground">Nothing has run yet. A run comes here when you start it, and stays.</p> : (
            <ul className="-mx-2">
              {rows.map((row) => <HistRow key={row.flowId} row={{ ...row, project: projectByFlow.get(row.flowId) }} onClick={() => setSelectedFlowId(row.flowId)} />)}
            </ul>
          )}
        </>
      )}

      {reviewRun && (
        <Dialog open onOpenChange={open => { if (!open) setReviewRun(undefined); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Run it again?</DialogTitle>
              <DialogDescription>A new run starts with the same inputs.</DialogDescription>
            </DialogHeader>
            {rerun.panel}
            <DialogFooter>
              <Button variant="outline" onClick={() => setReviewRun(undefined)}>Cancel</Button>
              <Button disabled={!rerun.data} onClick={() => {
                if (!rerun.data) return;
                onRunAgain?.(reviewRun.conduitName, reviewRun.inputs, rerun.data.runPath, rerun.data.launchDigest);
                setReviewRun(undefined);
              }}>Run again</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <FlowDrawer
        open={!!selectedFlowId}
        onClose={handleDrawerClose}
        flowId={selectedFlowId}
        title={selectedRow?.conduit ?? priorFlow?.conduitName ?? ""}
        subtitle={getConduitSync(selectedLiveRun?.conduitName ?? priorFlow?.conduitName ?? "", conduits)?.description}
        badge={selectedRow?.state}
        tasks={drawerTasks}
        logLines={drawerLogs}
        startedAt={drawerStartedAt}
        duration={priorFlow?.duration}
        hitl={drawerHitl}
        onRespondToHitl={
          onRespondToHitl && selectedLiveRun?.hitlRequest
            ? (answers) => onRespondToHitl(selectedLiveRun.flowId, answers)
            : undefined
        }
        agentInputs={drawerAgentInputs}
        onAnswerAgentInput={
          onAnswerAgentInput
            ? (request, answer) =>
                onAnswerAgentInput(request.flowId, request.requestId, answer)
            : undefined
        }
        inputs={selectedLiveRun?.inputs}
        runPath={selectedLiveRun?.runPath || priorRunPath}
        onRunAgain={
          // Only a run this tab started knows its inputs; a prior flow resumed
          // here carries an empty path and would rerun nowhere.
          onRunAgain && selectedLiveRun && selectedLiveRun.status !== "running" && selectedLiveRun.runPath
            ? () => {
                const rerunRecipe = getConduitSync(selectedLiveRun.conduitName, conduits);
                if (!rerunRecipe) { toast.error("Load this page again to see this workflow first."); return; }
                if (rerunRecipe.recipeScope) setReviewRun(selectedLiveRun);
                else onRunAgain(selectedLiveRun.conduitName, selectedLiveRun.inputs, selectedLiveRun.runPath);
              }
            : undefined
        }
        onOpenPath={
          selectedLiveRun?.runPath
            ? () => openPath(selectedLiveRun.conduitName, selectedLiveRun.runPath)
            : priorRunPath
              ? () => openPath(selectedFlowId ?? "", priorRunPath)
              : undefined
        }
        onCancel={
          selectedLiveRun && onCancelRun
            ? () => {
                setPendingCancelFlowId(selectedLiveRun.flowId);
                setCancelConfirmOpen(true);
              }
            : undefined
        }
        hideCancel={drawerHideCancel}
        onResume={
          onResumeRun
            ? selectedLiveRun && (selectedLiveRun.status === "cancelled" || selectedLiveRun.status === "failed")
              ? () => onResumeRun(selectedLiveRun.flowId)
              : !selectedLiveRun && (priorFlow?.status === "cancelled" || priorFlow?.status === "failed") && selectedFlowId
                ? () => onResumeRun(selectedFlowId, priorFlow.conduitName)
                : undefined
            : undefined
        }
        childRuns={childRuns.length > 0 ? childRuns : priorChildRuns}
      />

      <Dialog open={cancelConfirmOpen} onOpenChange={setCancelConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop this run?</DialogTitle>
            <DialogDescription>What works now is cut off. You can go on with the run later.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCancelConfirmOpen(false)}
            >
              Keep running
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (pendingCancelFlowId && onCancelRun) {
                  onCancelRun(pendingCancelFlowId);
                }
                setCancelConfirmOpen(false);
                setPendingCancelFlowId(undefined);
                handleDrawerClose();
              }}
            >
              Stop
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
