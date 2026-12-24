import { useMemo } from "react";
import { FlowMap, type MapStep } from "@/features/flow/FlowMap";
import type { Mark } from "@/features/work/Line";
import type { RunTask } from "@/types/run";

export function statusLabel(task: RunTask): string {
  switch (task.status) {
    case "running":
      return task.of > 1 ? `Round ${task.iteration} of ${task.of}` : "Running";
    case "completed":
      return task.iteration > 1 ? `Done · ${task.iteration} rounds` : "Done";
    case "failed":
      return task.of > 1 ? `Failed · round ${task.iteration}` : "Failed";
    case "pending":
      return "Not yet";
    case "cancelled":
      return "Stopped";
    default:
      return task.status[0]?.toUpperCase() + task.status.slice(1);
  }
}

const MARKS: Record<string, Mark> = { completed: "done", running: "work", failed: "fail", cancelled: "stop" };

/** How a step goes, as the drawing shows it. `waiting` says that the run waits for the person. */
export function stateOf(task: RunTask, waiting: boolean, current: string[]): NonNullable<MapStep["state"]> {
  // With more than one step going, only a question is sure to be the one that waits.
  const asks = task.status === "running" && (task.tool === "tool:hitl" || (waiting && current.length === 1));
  return asks ? { mark: "ask", label: "Needs you" } : { mark: MARKS[task.status] ?? "wait", label: statusLabel(task) };
}

/** A run on the drawing of its workflow: the colour is where it has been. */
export function RunMap({ tasks, current, waiting = false, selected, onSelect }: {
  tasks: RunTask[];
  /** Steps running now, while the run is live. */
  current: string[];
  waiting?: boolean;
  selected?: string;
  onSelect: (task: string) => void;
}) {
  const steps = useMemo(() => tasks.map((task) => ({ ...task, state: stateOf(task, waiting, current) })), [tasks, waiting, current]);
  return <FlowMap steps={steps} selected={selected} onSelect={onSelect} testId="run-map" />;
}
