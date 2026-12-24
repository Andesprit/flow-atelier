import { useContext } from "react";
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from "@xyflow/react";
import type { TaskCondition } from "@/types/conduit";
import { courseOf, type Spot } from "@/features/flow/map";
import { CanvasActions } from "../canvas-actions";

export interface DepEdgeData extends Record<string, unknown> {
  condition?: TaskCondition;
  /** Points it goes through, round the steps that are in between. */
  via?: Spot[];
  whole?: boolean;
}

/** From a handle to the middle of the mark it belongs to. */
const DOWN = { source: 41, target: 13 };

/** A pattern without the signs that only a computer needs. The whole one is in its title. */
export const plainly = (pattern: string) => pattern.replace(/\\[sb][*+?]?/g, " ").replace(/[\^$\\]/g, "").replace(/\s+/g, " ").trim();

/** The flow from one step to the next. Where it depends on what the step said, it is broken and says so. */
export function DepEdge({ id, source, target, sourceX, sourceY, targetX, targetY, data }: EdgeProps) {
  const { condition, via = [], whole } = (data ?? {}) as DepEdgeData;
  const { openLine } = useContext(CanvasActions);
  const from = { x: sourceX, y: sourceY - DOWN.source }, to = { x: targetX, y: targetY + DOWN.target };
  const points = [from, ...via, to];
  // The label is on the last piece, closer to the step that has to wait than to the others that begin where it does.
  const last = points[points.length - 2];
  const at = { x: last.x + (to.x - last.x) * 0.784, y: last.y + (to.y - last.y) * 0.664 };
  return (
    <>
      <BaseEdge id={id} path={courseOf(points)} interactionWidth={22} data-whole={whole || undefined} data-gate={!!condition || undefined} />
      {condition && (
        <EdgeLabelRenderer>
          <button type="button" data-testid="edge-label" data-conditional={condition.kind} title={condition.pattern || undefined}
            onClick={(event) => { event.stopPropagation(); openLine({ source, target, x: event.clientX, y: event.clientY }); }}
            style={{ transform: `translate(-50%, -50%) translate(${at.x}px, ${at.y}px)` }}
            className="nodrag nopan pointer-events-auto absolute max-w-40 truncate rounded-full border border-flow bg-background px-2 py-0.5 text-micro font-medium text-foreground">
            {condition.kind === "match" ? "if" : "unless"} {(condition.pattern && plainly(condition.pattern)) || "…"}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
