import { useCallback, useState, useEffect, useRef, useMemo } from "react";
import { MousePointer2, Hand, Maximize, Minus, Plus, WandSparkles } from "lucide-react";
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  applyNodeChanges,
  applyEdgeChanges,
  MiniMap,
  type Node,
  type Edge,
  type Connection,
  type OnNodesChange,
  type OnEdgesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { Conduit, ConduitTask, ToolType } from "@/types/conduit";
import { layoutFlow } from "@/features/flow/map";
import { IconButton, isTouch } from "@/features/work/ui";
import { TaskNode, NODE, type TaskNodeData } from "./TaskNode";
import { DepEdge, type DepEdgeData } from "./DepEdge";
import { LineKinds, PointMenu, StepKinds, type EdgeKind } from "./menus";
import { CanvasActions } from "../canvas-actions";
import { withoutCondition } from "@/utils/conditions";

const nodeTypes = { task: TaskNode };
const edgeTypes = { dep: DepEdge };

const DEFAULT_EXTENT: [[number, number], [number, number]] = [[-1500, -1000], [1500, 1000]];
const EXTENT_PAD = 600;
/** From one row of steps to the next, and the room for what a step is called. */
const ROOM = { step: 112, words: NODE.width - NODE.x + 10 };
/** With fewer steps than this all of them are in sight. */
const MANY = 12;
const FIT = { padding: 0.18, maxZoom: 1, duration: 300 };

interface Point { x: number; y: number }

interface CanvasProps {
  conduit: Conduit;
  onSelect: (task: ConduitTask | undefined) => void;
  onUpdateTask: (name: string, partial: Partial<ConduitTask>) => void;
  onDeleteTask: (name: string) => void;
  /** Put a step in, after the one named or on its own. */
  onAddTask: (tool: ToolType, after?: string) => void;
  /** Forget where steps were dragged to, so that they are laid out again. */
  onTidy: () => void;
}

export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function CanvasInner({ conduit, onSelect, onUpdateTask, onDeleteTask, onAddTask, onTidy }: CanvasProps) {
  const rf = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(100);
  const [containerSize, setContainerSize] = useState({ w: 800, h: 600 });
  const [line, setLine] = useState<(Point & { source: string; target: string }) | null>(null);
  const [adding, setAdding] = useState<(Point & { after?: string }) | null>(null);
  // One finger moves the canvas.
  const [mode, setMode] = useState<"select" | "pan">(() => (isTouch() ? "pan" : "select"));
  const [spaceHeld, setSpaceHeld] = useState(false);
  const dragPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());

  const conduitRef = useRef(conduit);
  conduitRef.current = conduit;

  const activeMode = spaceHeld ? "pan" : mode;

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      // A button that has the focus takes the key itself.
      if (e.code === "Space" && !e.repeat && !(e.target as Element).closest?.("input, textarea, select, button, summary, [role=button]")) {
        e.preventDefault();
        setSpaceHeld(true);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, []);

  const drawn = useMemo(() => {
    const map = layoutFlow(conduit.tasks, ROOM);
    const by = new Map(conduit.tasks.map((t) => [t.name, t]));
    return {
      // Steps lie where the flow puts them, but for the ones a person dragged.
      nodes: conduit.tasks.map((t): Node<TaskNodeData> => ({
        id: t.name,
        type: "task",
        position: t.position ?? { x: map.at.get(t.name)!.x - NODE.x, y: map.at.get(t.name)!.y - NODE.y },
        data: {
          name: t.name,
          tool: t.tool,
          description: t.description,
          repeat: t.repeat,
          until: t.until,
          while: t.while,
          onExhaust: t.onExhaust,
          first: map.first.has(t.name),
          last: map.last.has(t.name),
          neck: map.necks.has(t.name),
        },
      })),
      edges: map.streams.map(({ from, to, via, whole }): Edge<DepEdgeData> => ({
        id: `${from}->${to}`,
        source: from,
        target: to,
        type: "dep",
        data: {
          condition: by.get(to)!.conditions?.[from],
          whole,
          // The way round other steps holds while both ends are where the flow put them.
          via: by.get(from)!.position || by.get(to)!.position ? [] : via,
        },
      })),
    };
  }, [conduit.tasks]);

  const [nodes, setNodes] = useState(drawn.nodes);
  useEffect(() => {
    setNodes((prev) => {
      const selectedIds = new Set(prev.filter((n) => n.selected).map((n) => n.id));
      if (selectedIds.size === 0) return drawn.nodes;
      return drawn.nodes.map((n) => (selectedIds.has(n.id) ? { ...n, selected: true } : n));
    });
  }, [drawn]);

  const onNodesChange: OnNodesChange<Node<TaskNodeData>> = useCallback((changes) => {
    // Track position changes during drag for multi-select sync
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        dragPositionsRef.current.set(change.id, change.position);
      }
    }
    setNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const [edges, setEdges] = useState(drawn.edges);
  useEffect(() => setEdges(drawn.edges), [drawn]);

  const onEdgesChange: OnEdgesChange = useCallback((changes) => {
    // Only apply non-structural changes (select). Edge structure (add/remove)
    // is derived from conduit state — applying those here causes ghost edges.
    const safe = changes.filter((c) => c.type === "select");
    if (safe.length > 0) {
      setEdges((eds) => applyEdgeChanges(safe, eds));
    }
  }, []);

  const extent = useMemo((): [[number, number], [number, number]] => {
    if (nodes.length === 0) return DEFAULT_EXTENT;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      const w = n.measured?.width ?? NODE.width;
      const h = n.measured?.height ?? NODE.height;
      minX = Math.min(minX, n.position.x);
      minY = Math.min(minY, n.position.y);
      maxX = Math.max(maxX, n.position.x + w);
      maxY = Math.max(maxY, n.position.y + h);
    }
    return [
      [minX - EXTENT_PAD, minY - EXTENT_PAD],
      [maxX + EXTENT_PAD, maxY + EXTENT_PAD],
    ];
  }, [nodes]);

  // Track container dimensions for dynamic minZoom
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setContainerSize({
        w: entry.contentRect.width,
        h: entry.contentRect.height,
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // minZoom so the entire extent fits in the viewport
  const minZoom = useMemo(() => {
    const extentW = extent[1][0] - extent[0][0];
    const extentH = extent[1][1] - extent[0][1];
    if (extentW <= 0 || extentH <= 0) return 0.05;
    return Math.min(containerSize.w / extentW, containerSize.h / extentH, 1);
  }, [extent, containerSize]);

  // All of it is in sight when it opens, and when there is more of it.
  const seen = useRef({ name: "", steps: 0 });
  useEffect(() => {
    const { name, steps } = seen.current;
    seen.current = { name: conduit.name, steps: conduit.tasks.length };
    if (!conduit.tasks.length || (name === conduit.name && conduit.tasks.length <= steps)) return;
    const id = setTimeout(() => void rf.fitView(name === conduit.name ? FIT : { ...FIT, duration: 0 }), 60);
    return () => clearTimeout(id);
  }, [conduit.name, conduit.tasks.length, rf]);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (spaceHeld) return;
      onSelect(conduit.tasks.find((t) => t.name === node.id));
    },
    [conduit, onSelect, spaceHeld],
  );

  const onPaneClick = useCallback(() => {
    onSelect(undefined);
  }, [onSelect]);

  const onNodeDragStop = useCallback(
    (_: React.MouseEvent, _node: Node) => {
      // Flush all tracked positions (handles multi-select drag)
      for (const [id, position] of dragPositionsRef.current) {
        onUpdateTask(id, { position });
      }
      dragPositionsRef.current.clear();
    },
    [onUpdateTask],
  );

  const taskOf = (name: string) => conduitRef.current.tasks.find((t) => t.name === name);

  /** Water does not flow back: a step cannot wait for one that waits for it. */
  const canJoin = ({ source, target }: { source: string | null; target: string | null }) => {
    const seen = new Set<string>();
    const waitsFor = (name: string): boolean => name === target || (!seen.has(name) && !!seen.add(name) && !!taskOf(name)?.dependsOn.some(waitsFor));
    return !!source && !!target && !waitsFor(source);
  };

  const join = ({ source, target }: Connection) => {
    const task = taskOf(target);
    if (task && !task.dependsOn.includes(source)) onUpdateTask(target, { dependsOn: [...task.dependsOn, source] });
  };

  const kindOf = ({ source, target }: { source: string; target: string }): EdgeKind =>
    taskOf(target)?.conditions?.[source]?.kind ?? "depends_on";

  const pickKind = (kind: EdgeKind) => {
    const { source, target } = line!;
    setLine(null);
    const task = taskOf(target);
    if (!task) return;
    if (kind === "depends_on") onUpdateTask(target, { conditions: withoutCondition(task, source) });
    else {
      onUpdateTask(target, { conditions: { ...task.conditions, [source]: { ...task.conditions?.[source], kind, pattern: task.conditions?.[source]?.pattern ?? "" } } });
      // What it has to say is written there.
      onSelect(task);
    }
  };

  const cut = (source: string, target: string) => {
    const task = taskOf(target);
    if (task) onUpdateTask(target, { dependsOn: task.dependsOn.filter((d) => d !== source), conditions: withoutCondition(task, source) });
  };

  const onNodesDelete = useCallback(
    (deleted: Node[]) => {
      for (const node of deleted) {
        onDeleteTask(node.id);
      }
    },
    [onDeleteTask],
  );

  const onEdgesDelete = (deleted: Edge[]) => deleted.forEach((edge) => cut(edge.source, edge.target));

  const onReconnect = (old: Edge, now: Connection) => {
    if (old.target !== now.target) {
      cut(old.source, old.target);
      return join(now);
    }
    const task = taskOf(now.target);
    if (task) onUpdateTask(now.target, { dependsOn: [...task.dependsOn.filter((d) => d !== old.source && d !== now.source), now.source], conditions: withoutCondition(task, old.source) });
  };

  const actions = useMemo(() => ({
    addAfter: (after: string, at: Point) => setAdding({ after, ...at }),
    openLine: setLine,
  }), []);

  return (
    <CanvasActions.Provider value={actions}>
      <div className="relative h-full w-full overflow-hidden">
        <div
          ref={canvasRef}
          data-testid="designer-canvas"
          className="relative h-full w-full"
          style={{ "--xy-background-color": "transparent" } as React.CSSProperties}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={join}
            isValidConnection={canJoin}
            onNodesDelete={onNodesDelete}
            onEdgesDelete={onEdgesDelete}
            onEdgeClick={(event, edge) => setLine({ source: edge.source, target: edge.target, x: event.clientX, y: event.clientY })}
            onReconnect={onReconnect}
            // onMoveEnd, not onMove: onMove fires every frame of a pan or zoom,
            // so re-rendering the whole canvas from it just to refresh a
            // percentage label cost a render per frame for the entire gesture.
            onMoveEnd={() => setZoom(Math.round(rf.getZoom() * 100))}
            onNodeDragStop={onNodeDragStop}
            edgesReconnectable
            // A click on the end of a line adds a step. Only a drag joins two.
            connectOnClick={false}
            connectionRadius={48}
            zoomOnDoubleClick={false}
            defaultViewport={{ x: 80, y: 60, zoom: 1 }}
            proOptions={{ hideAttribution: true }}
            panOnScroll
            zoomOnScroll
            panOnDrag={activeMode === "pan"}
            selectionOnDrag={activeMode === "select"}
            nodesDraggable={activeMode === "select"}
            minZoom={minZoom}
            maxZoom={1.5}
            nodeOrigin={[0, 0]}
            translateExtent={extent}
            nodeExtent={extent}
          >
            {conduit.tasks.length > MANY && (
              <MiniMap
                pannable
                zoomable
                className="!hidden lg:!block"
                style={{ backgroundColor: "var(--color-card)", width: 160, height: 110 }}
                maskColor="color-mix(in oklch, var(--color-background) 55%, transparent)"
                nodeColor="var(--color-flow)"
                nodeBorderRadius={24}
              />
            )}
          </ReactFlow>
        </div>

        {conduit.tasks.length === 0 && (
          <button type="button" className="step-begin" onClick={(event) => {
            const { right, top } = event.currentTarget.firstElementChild!.getBoundingClientRect();
            setAdding({ x: right, y: top });
          }}>
            <span className="step-ring"><Plus aria-hidden /></span>
            <span className="text-panel font-semibold">Add the first step</span>
            <span className="max-w-[34ch] text-body text-muted-foreground">A command, a question to you, or an agent. The next ones go on from it.</span>
          </button>
        )}

        <div
          data-testid="canvas-toolbar"
          className="absolute right-3 bottom-3 z-dropdown flex items-center gap-0.5 rounded-md border border-border bg-card p-1 shadow-md max-lg:left-3 max-lg:justify-center"
        >
          <IconButton label="Select" aria-pressed={mode === "select"} onClick={() => setMode("select")}><MousePointer2 /></IconButton>
          <IconButton label="Move the canvas" aria-pressed={mode === "pan"} onClick={() => setMode("pan")}><Hand /></IconButton>
          <span aria-hidden className="mx-1 h-5 w-px bg-border" />
          <IconButton label="Zoom out" onClick={() => void rf.zoomOut({ duration: 150 })}><Minus /></IconButton>
          <button type="button" title="Back to full size" onClick={() => void rf.zoomTo(1, { duration: 200 })}
            className="h-7 min-w-12 rounded-sm text-label tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pointer-coarse:h-10">{zoom}%</button>
          <IconButton label="Zoom in" onClick={() => void rf.zoomIn({ duration: 150 })}><Plus /></IconButton>
          <IconButton label="Show all of it" onClick={() => void rf.fitView(FIT)}><Maximize /></IconButton>
          <IconButton label="Tidy up" onClick={() => { onTidy(); setTimeout(() => void rf.fitView(FIT), 50); }}><WandSparkles /></IconButton>
        </div>
      </div>

      {adding && (
        <PointMenu at={adding} label="Add a step" onClose={() => setAdding(null)} className="w-72">
          <StepKinds onPick={(tool) => { onAddTask(tool, adding.after); setAdding(null); }} />
        </PointMenu>
      )}
      {line && (
        <PointMenu at={line} label="When it runs" onClose={() => setLine(null)} className="w-64">
          <LineKinds current={kindOf(line)} onPick={pickKind} onRemove={() => { cut(line.source, line.target); setLine(null); }} />
        </PointMenu>
      )}
    </CanvasActions.Provider>
  );
}
