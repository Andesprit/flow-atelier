import { useState, useCallback, useMemo, useEffect } from "react";
import { useLocation } from "react-router-dom";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  DragOverlay,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Plus, Trash2 } from "lucide-react";
import { startTask } from "@/runner/engine";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useTaskStore } from "@/runner";
import { openRunState, useKanbanRuns } from "@/context/LiveRunsContext";
import { getConduitCached } from "@/services/conduits";

import {
  loadProjects,
  saveProjects,
  loadActiveProjectId,
  saveActiveProjectId,
} from "@/services/storage/projects";
import { KANBAN_COLUMNS } from "@/constants/kanban";
import type { Task, ColumnId } from "@/types/task";
import type { LiveRun } from "@/hooks/useConduit";
import { USE_MOCK } from "@/config/env";
import { cancelTask as cancelEngine } from "@/runner";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/features/work/ui";
import { BoardCard } from "./components/BoardCard";
import { TaskCard } from "./components/TaskCard";
import { TaskCardRunning } from "./components/TaskCardRunning";
import { KanbanColumn } from "./components/KanbanColumn";
import { TaskDrawer } from "./components/TaskDrawer";
import { NewTaskDialog } from "./components/NewTaskDialog";
import { NewProjectDialog } from "./components/NewProjectDialog";
import { DeleteProjectDialog } from "./components/DeleteProjectDialog";
import { DateRangePicker } from "./components/DateRangePicker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type DatePreset = "all" | "today" | "yesterday" | "week" | "month" | "custom";

const DATE_OPTIONS: Array<{ value: DatePreset; label: string }> = [
  { value: "all", label: "All time" },
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "custom", label: "Date range" },
];

function dateFilterRange(preset: DatePreset, customFrom?: string, customTo?: string): [number, number] | null {
  const now = Date.now();
  const DAY = 86_400_000;
  switch (preset) {
    case "today": {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      return [start.getTime(), now + DAY];
    }
    case "yesterday": {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      return [start.getTime() - DAY, start.getTime()];
    }
    case "week": {
      const d = new Date(); d.setDate(d.getDate() - d.getDay());
      d.setHours(0, 0, 0, 0);
      return [d.getTime(), d.getTime() + 7 * DAY];
    }
    case "month": {
      const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0);
      return [d.getTime(), now + DAY];
    }
    case "custom": {
      if (!customFrom || !customTo) return null;
      const [fy, fm, fd] = customFrom.split("-").map(Number);
      const [ty, tm, td] = customTo.split("-").map(Number);
      const from = new Date(fy, fm - 1, fd, 0, 0, 0, 0);
      const to = new Date(ty, tm - 1, td, 23, 59, 59, 999);
      return [from.getTime(), to.getTime()];
    }
    default:
      return null;
  }
}

const ALL_PROJECTS = "__all__";

/** What to do next where there is nothing. */
const EMPTY_COLUMN: Record<ColumnId, string> = {
  todo: "Nothing waits here. Add a workflow or a step to run later.",
  in_progress: "Nothing runs. Drag a card here to start it, or open the card and press Run.",
  done: "What is done comes here, with its log.",
};

const ALLOWED_DROPS: Partial<Record<ColumnId, ColumnId[]>> = {
  todo: ["in_progress"],
  done: ["todo", "in_progress"],
};

function tasksStructuralEqual(a: Task[], b: Task[]) {
  if (a.length !== b.length) return false;
  return a.every((t, i) => {
    const tb = b[i];
    return t === tb || (
      t.name === tb.name &&
      t.column === tb.column &&
      t.projectId === tb.projectId
    );
  });
}

export function Kanban() {
  const tasks = useStoreWithEqualityFn(useTaskStore, (s) => s.tasks, tasksStructuralEqual);
  const [selectedName, setSelectedName] = useState<string | undefined>();
  const [addOpen, setAddOpen] = useState(false);
  const [editTask, setEditTask] = useState<Task | undefined>();
  const [projects, setProjects] = useState(loadProjects);
  const [activeProjectId, setActiveProjectId] = useState(loadActiveProjectId);
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [customDateFrom, setCustomDateFrom] = useState("");
  const [customDateTo, setCustomDateTo] = useState("");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [deleteProjectOpen, setDeleteProjectOpen] = useState(false);
  const setTasks = useTaskStore((s) => s.setTasks);

  // The session and its task-store effects live in LiveRunsProvider, so a run
  // started here keeps going, and its card keeps moving, while the board is
  // not on screen.
  const { run: conduitRun, cancel: conduitCancel, resume: conduitResume, answerHITL: conduitAnswerHITL, answerAgentInput: conduitAnswerAgentInput, liveRuns } = useKanbanRuns();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const [activeTask, setActiveTask] = useState<Task | null>(null);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const name = event.active.data.current?.taskName as string | undefined;
    if (name) {
      const t = useTaskStore.getState().tasks.find((x) => x.name === name);
      setActiveTask(t ?? null);
    }
  }, []);

  // Single entry point for starting a task — shared by the drag handler and
  // the "run" button so both follow the exact same path (startTask +, for real
  // conduits, conduitRun). Keeping them in sync is the whole point.
  const runTaskByName = useCallback((taskName: string) => {
    const card = useTaskStore.getState().tasks.find(t => t.name === taskName);
    if (!card) return;
    const current = getConduitCached(card.name);
    if (card.needsReview || card.recipeScope !== current?.recipeScope || (current?.recipeScope && !card.launchDigest)) {
      setEditTask(card);
      setAddOpen(true);
      return;
    }
    const result = startTask(taskName);
    if (result?.needsConduitRun) {
      const task = useTaskStore.getState().tasks.find((t) => t.name === taskName);
      const conduit = task ? getConduitCached(task.name) : undefined;
      if (conduit && task) {
        conduitRun(conduit.name, task.inputs, task.runPath ?? "", task.launchDigest);
      }
    }
  }, [conduitRun]);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    setActiveTask(null);
    const { active, over } = event;
    if (!over) return;

    const sourceColumn = active.data.current?.column as ColumnId;
    const targetColumn = over.id as ColumnId;
    const taskName = active.data.current?.taskName as string;

    const allowed = ALLOWED_DROPS[sourceColumn];
    if (!allowed?.includes(targetColumn)) return;

    if (targetColumn === "in_progress") {
      runTaskByName(taskName);
    } else {
      useTaskStore.getState().updateTask(taskName, (t) => ({
        ...t,
        column: targetColumn,
        flow: undefined,
      }));
    }
  }, [runTaskByName]);

  const handleDragCancel = useCallback(() => setActiveTask(null), []);

  // Display intent from the top-bar link to running work: show the card that
  // owns this exact flow, in its own project, without running anything.
  const location = useLocation();
  const openFlowId = openRunState(location.state);
  useEffect(() => {
    if (!openFlowId) return;
    const task = useTaskStore.getState().tasks.find((t) => t.flow?.flowId === openFlowId);
    if (!task) return;
    setActiveProjectId((current) => (current === ALL_PROJECTS ? current : task.projectId));
    setSelectedName(task.name);
  }, [openFlowId, location.key]);

  const showAllProjects = activeProjectId === ALL_PROJECTS;
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? { id: "", name: "" },
    [projects, activeProjectId],
  );

  const handleProjectSwitch = useCallback((id: string) => {
    if (id === "__new__") {
      setNewProjectOpen(true);
      return;
    }
    setActiveProjectId(id);
    saveActiveProjectId(id);
  }, []);

  const handleCreateProject = useCallback((name: string) => {
    const newProject = { id: `proj-${Date.now()}`, name };
    const updated = [...projects, newProject];
    setProjects(updated);
    saveProjects(updated);
    setActiveProjectId(newProject.id);
    saveActiveProjectId(newProject.id);
  }, [projects]);

  const projectHasRunningTasks = tasks.some(
    (t) => t.projectId === activeProject.id && t.column === "in_progress",
  );

  const projectHasHistory = tasks.some(
    (t) => t.projectId === activeProject.id && t.flow,
  );

  const handleDeleteProject = useCallback(() => {
    const remaining = projects.filter((p) => p.id !== activeProject.id);
    setProjects(remaining);
    saveProjects(remaining);
    setTasks(tasks.filter((t) => t.projectId !== activeProject.id));
    const nextActive = remaining[0];
    if (nextActive) {
      setActiveProjectId(nextActive.id);
      saveActiveProjectId(nextActive.id);
    } else {
      setActiveProjectId(ALL_PROJECTS);
      saveActiveProjectId(ALL_PROJECTS);
    }
  }, [projects, activeProject.id, tasks, setTasks]);

  const filterRange = useMemo(() => dateFilterRange(datePreset, customDateFrom, customDateTo), [datePreset, customDateFrom, customDateTo]);

  const filterByDate = useCallback(
    (colId: ColumnId, colTasks: Task[]) => {
      if (colId === "todo" || !filterRange) return colTasks;
      const [from, to] = filterRange;
      return colTasks.filter((t) => {
        const ts = t.flow?.startedAt ?? t.createdAt;
        return ts >= from && ts <= to;
      });
    },
    [filterRange],
  );

  const handleTaskClick = useCallback((task: Task) => {
    if (task.column === "todo") {
      setEditTask(task);
      setAddOpen(true);
    } else {
      setSelectedName(task.name);
    }
  }, []);

  const closeDialog = useCallback((open: boolean) => {
    setAddOpen(open);
    if (!open) setEditTask(undefined);
  }, []);

  const projectFilter = useCallback((t: Task) => {
    if (t.projectId === "__dashboard__") return false;
    if (showAllProjects) return true;
    return t.projectId === activeProject.id;
  }, [showAllProjects, activeProject.id]);

  return (
    <div className="flex min-h-full flex-col lg:h-full">
      <header className="flow-sky flex shrink-0 items-center gap-2 border-b px-4 max-lg:h-auto max-lg:flex-wrap max-lg:py-2.5 lg:px-5">
        <h1 className="mr-2 text-panel font-semibold max-lg:w-full">Board</h1>
        <Select value={activeProjectId} onValueChange={handleProjectSwitch}>
          <SelectTrigger aria-label="Filter by project" className="h-8 w-auto max-w-52 gap-2 pointer-coarse:h-10">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
            ))}
            <SelectItem value="__new__">New project…</SelectItem>
          </SelectContent>
        </Select>
        <Select value={datePreset} onValueChange={(v) => setDatePreset(v as DatePreset)}>
          <SelectTrigger aria-label="Filter by date" className="h-8 w-auto gap-2 pointer-coarse:h-10">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DATE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {datePreset === "custom" && (
          <DateRangePicker
            from={customDateFrom}
            to={customDateTo}
            onConfirm={(f, t) => {
              setCustomDateFrom(f);
              setCustomDateTo(t);
            }}
          />
        )}
        {!showAllProjects && (
          <IconButton label="Delete this project" title={projectHasRunningTasks ? "Something still runs in this project" : undefined} disabled={projectHasRunningTasks} onClick={() => setDeleteProjectOpen(true)}><Trash2 /></IconButton>
        )}
        <Button type="button" size="sm" onClick={() => { setEditTask(undefined); setAddOpen(true); }} className="ml-auto"><Plus className="size-4" aria-hidden /> Add</Button>
      </header>

      <DndContext
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <div className="grid min-h-0 w-full max-w-[1600px] flex-1 grid-cols-1 gap-x-8 gap-y-8 px-4 pt-6 lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)] lg:px-5">
          {KANBAN_COLUMNS.map((col) => {
            const colTasks = filterByDate(col.id, tasks
              .filter((t) => t.column === col.id && projectFilter(t))
              .sort((a, b) => b.createdAt - a.createdAt));
            return (
              <KanbanColumn key={col.id} id={col.id} title={col.title} count={colTasks.length}>
                {colTasks.map((t) => (
                  <CardSelector
                    key={t.name}
                    task={t}
                    selected={selectedName === t.name}
                    onClick={() => handleTaskClick(t)}
                    liveRuns={liveRuns}
                    onCancelRun={conduitCancel}
                  />
                ))}
                {colTasks.length === 0 && <p className="max-w-[36ch] text-body text-muted-foreground">{EMPTY_COLUMN[col.id]}</p>}
              </KanbanColumn>
            );
          })}
        </div>
        <DragOverlay dropAnimation={null}>
          {activeTask && <BoardCard task={activeTask} conduit={getConduitCached(activeTask.name)} className="border-primary shadow-lg" />}
        </DragOverlay>
      </DndContext>

      <TaskDrawer
        taskName={selectedName}
        onClose={() => setSelectedName(undefined)}
        liveRuns={liveRuns}
        onCancelRun={conduitCancel}
        onResumeRun={conduitResume}
        onRespondToHitl={conduitAnswerHITL}
        onAnswerAgentInput={conduitAnswerAgentInput}
      />
      <NewTaskDialog open={addOpen} onOpenChange={closeDialog} editTask={editTask} onRun={runTaskByName} projectId={showAllProjects ? (projects[0]?.id ?? "default") : activeProject.id} />
      <NewProjectDialog open={newProjectOpen} onOpenChange={setNewProjectOpen} onCreate={handleCreateProject} />
      <DeleteProjectDialog
        open={deleteProjectOpen}
        onOpenChange={setDeleteProjectOpen}
        projectName={activeProject?.name ?? ""}
        hasHistory={projectHasHistory}
        onConfirm={handleDeleteProject}
      />
    </div>
  );
}

function CardSelector({
  task,
  selected,
  onClick,
  liveRuns,
  onCancelRun,
}: {
  task: Task;
  selected: boolean;
  onClick: () => void;
  liveRuns: LiveRun[];
  onCancelRun: (flowId: string) => void;
}) {
  if (task.column === "in_progress" && task.flow) {
    return (
      <TaskCardRunning
        task={task}
        selected={selected}
        onClick={onClick}
        onCancel={runningCardCancel(task, liveRuns, onCancelRun)}
      />
    );
  }
  return <TaskCard task={task} selected={selected} onClick={onClick} />;
}

/**
 * What the cancel button on a running card does, or `undefined` to hide it.
 *
 * A run the server is hosting is cancelled on the server, exactly as the
 * drawer does. The demo simulator (mock mode) cancels in the browser. Any
 * other running card has no server run to cancel, so it gets no button:
 * moving the card while the work goes on would say it stopped when it did not.
 */
export function runningCardCancel(
  task: Task,
  liveRuns: LiveRun[],
  onCancelRun: (flowId: string) => void,
): (() => void) | undefined {
  const flowId = task.flow?.flowId;
  const liveRun = flowId ? liveRuns.find((r) => r.flowId === flowId) : undefined;
  if (liveRun) {
    return liveRun.status === "running" ? () => onCancelRun(liveRun.flowId) : undefined;
  }
  return USE_MOCK ? () => cancelEngine(task.name) : undefined;
}
