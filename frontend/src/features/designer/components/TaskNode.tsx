import { useContext, type KeyboardEvent, type MouseEvent } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Plus, Repeat } from "lucide-react";
import { cn } from "@lib/cn";
import type { ToolType } from "@/types/conduit";
import { toolLabel } from "@/constants/tools";
import { StepMark } from "@/features/flow/FlowMap";
import { CanvasActions } from "../canvas-actions";

export interface TaskNodeData extends Record<string, unknown> {
  name: string;
  tool: ToolType;
  description: string;
  repeat?: number;
  until?: string | null;
  while?: string | null;
  onExhaust?: "complete" | "fail";
  /** Nothing comes before it, or after it. */
  first?: boolean;
  last?: boolean;
  /** All of the flow goes through it. */
  neck?: boolean;
}

/** The size of a step, and where the middle of its mark is in it. `flow.css` draws it so. */
export const NODE = { width: 236, height: 48, x: 13, y: 24 };

export function TaskNode({ data, selected }: NodeProps) {
  const d = data as TaskNodeData;
  const { addAfter } = useContext(CanvasActions);
  const loopKind = d.until != null ? "until" : d.while != null ? "while" : null;
  const predicate = d.until ?? d.while;
  const match = predicate?.match(/^output\.(?:not_)?match\((.*)\)$/);
  const warns = loopKind != null && d.onExhaust !== "fail";
  const loop = `Runs up to ${d.repeat} times${loopKind ? `, ${loopKind} it says ${match?.[1] ?? predicate}` : ""}.${warns ? " If that never comes, the next steps run on the last result. Turn on “Fail the run” to stop instead." : ""}`;
  const add = (event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
    const { right, top } = event.currentTarget.getBoundingClientRect();
    addAfter(d.name, { x: right, y: top });
  };
  return (
    <div data-testid="task-node" data-node-name={d.name} data-chosen={selected || undefined} data-neck={d.neck || undefined}
      className="step-node group" style={{ width: NODE.width, height: NODE.height }}>
      {d.first && <span aria-hidden className="step-in" />}
      {d.last && <span aria-hidden className="step-out" />}
      <StepMark tool={d.tool} className="absolute top-[11px] left-0" />
      <div className="step-words">
        <div className="truncate text-body font-semibold leading-tight">{d.description || d.name}</div>
        <div className="flex items-center gap-2 text-label leading-tight text-muted-foreground">
          <span className="truncate" data-testid="n-tool">{d.description ? `${d.name} · ${toolLabel(d.tool)}` : toolLabel(d.tool)}</span>
          {d.repeat != null && d.repeat > 1 && (
            <span role="img" aria-label={loop} title={loop} className={cn("flex shrink-0 items-center gap-0.5 font-medium", warns ? "text-warning" : "text-foreground")}>
              <Repeat className="size-3" aria-hidden /> {d.repeat}
            </span>
          )}
        </div>
      </div>
      {/* How the handles look is in styles/flow.css, for react-flow's own styles need `!important` there. */}
      <Handle type="target" position={Position.Top} isConnectableStart={false} className="step-port" />
      <Handle type="source" position={Position.Bottom} role="button" tabIndex={0} aria-label={`Add a step after ${d.name}`}
        title="Add a step after this one, or drag to join it to another" data-end={d.last || undefined} className="step-next"
        onClick={add} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); add(event); } }}>
        <Plus aria-hidden />
      </Handle>
    </div>
  );
}
