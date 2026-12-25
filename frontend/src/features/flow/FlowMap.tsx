import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bot, Terminal, Workflow } from "lucide-react";
import { cn } from "@/lib/cn";
import { toolLabel } from "@/constants/tools";
import { Sign, type Mark } from "@/features/work/Line";
import { courseOf, layoutFlow, plainest } from "./map";

/** Who or what does a step, drawn on its mark. One that asks the person has the colour of a question. */
export function StepMark({ tool, className }: { tool: string; className?: string }) {
  const asks = tool === "tool:hitl";
  const Icon = tool === "tool:bash" ? Terminal : tool === "tool:conduit" ? Workflow : Bot;
  return <span aria-hidden className={cn("step-mark", className)} data-asks={asks || undefined}>{asks ? "?" : <Icon />}</span>;
}

export interface MapStep {
  name: string;
  tool: string;
  description?: string;
  dependsOn: string[];
  /** How far it is, in a run. */
  state?: { mark: Mark; label: string };
}

const STEP = 68;
/** The least room for words, when there is no more for all that lies side by side. */
const LEAST = 92;
/** Space around the marks for what comes in, what goes out and the marks themselves. */
const TOP = 34, SIDE = 18, END = 34;

/** The colour is where the work has been. A workflow that is not running is all in its colour. */
const ran = (step: MapStep) => !step.state || !["wait", "none"].includes(step.state.mark);
const through = (step: MapStep) => !step.state || step.state.mark === "done";

/** A workflow as one drawing: it begins at the top, parts where steps run side by side, and joins again. */
export function FlowMap({ steps, selected, onSelect, words: most = 168, testId = "flow-map", className }: {
  steps: MapStep[];
  selected?: string;
  onSelect?: (name: string) => void;
  /** Room at the right of a mark, where there is enough of it. */
  words?: number;
  testId?: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => setRoom(entry.contentRect.width || Infinity));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const plain = useMemo(() => plainest(steps), [steps]);
  const wide = useMemo(() => layoutFlow(plain, { step: STEP, words: most }), [plain, most]);
  const { map, words } = useMemo(() => {
    let map = wide, words = most;
    while (map.width + SIDE + words > room && words > LEAST) map = layoutFlow(plain, { step: STEP, words: words = Math.max(LEAST, words - 12) });
    return { map, words };
  }, [plain, wide, most, room]);
  const by = new Map(steps.map((s) => [s.name, s]));
  // A step with nothing beside it may take more room for its words.
  const spots = [...map.at.values(), ...map.streams.flatMap((s) => s.via)];
  const free = ({ x, y }: { x: number; y: number }) => Math.min(...spots.filter((s) => s.y === y && s.x > x).map((s) => s.x - x - SIDE - 6), width - x - SIDE, most);
  const width = map.width + SIDE + words;
  const height = map.height + TOP + END;
  const lines = [
    ...map.streams.map(({ from, to, via, whole }) => ({ id: `${from}>${to}`, d: courseOf([map.at.get(from)!, ...via, map.at.get(to)!]), whole, on: through(by.get(from)!) && ran(by.get(to)!) })),
    ...[...map.first].map((name) => { const { x, y } = map.at.get(name)!; return { id: `>${name}`, d: `M${x} ${y - TOP}V${y}`, whole: map.necks.has(name), on: ran(by.get(name)!) }; }),
    ...[...map.last].map((name) => { const { x, y } = map.at.get(name)!; return { id: `${name}>`, d: `M${x} ${y}V${y + END - 3}`, whole: map.necks.has(name), on: through(by.get(name)!), end: true }; }),
    // What the water has reached lies over what it has not.
  ].sort((a, b) => Number(a.on) - Number(b.on));
  return (
    <div ref={box} className={className}>
      {/* Asks for the room that the whole drawing would like, whatever it gets. */}
      <div aria-hidden className="max-w-full" style={{ width: wide.width + SIDE + most }} />
      <div className="overflow-x-auto" data-testid={testId}>
      <div className="relative" style={{ width, height }}>
        <svg aria-hidden width={width} height={height} viewBox={`${-SIDE} ${-TOP} ${width} ${height}`} className="flow-map absolute inset-0">
          {lines.map(({ id, d, whole, on, ...rest }) => (
            <g key={id} data-on={on || undefined} data-whole={whole || undefined}>
              <path d={d} />
              {"end" in rest && <path data-bar="" d={`${d.replace(/V.*/, "")}m-10 ${END - 3}h20`} />}
            </g>
          ))}
        </svg>
        {steps.map((step) => {
          const spot = map.at.get(step.name)!, { x, y } = spot;
          const said = (
            <>
              <span className={cn("block truncate text-body font-semibold leading-tight", !ran(step) && "text-muted-foreground")}>{step.name}</span>
              <span className={cn("block truncate text-label leading-tight text-muted-foreground", step.state?.mark === "fail" && "text-destructive")}>{step.state?.label ?? toolLabel(step.tool)}</span>
            </>
          );
          const at = { left: x, top: y + TOP - 22, width: SIDE + Math.max(words, free(spot)) - 8 };
          return (
            <div key={step.name}>
              {onSelect ? (
                <button type="button" aria-pressed={step.name === selected} title={step.description || undefined} onClick={() => onSelect(step.name)}
                  data-testid={`run-map-node-${step.name}`} style={at}
                  className="absolute flex h-11 flex-col justify-center rounded-sm pl-9 pr-2 text-left transition-colors hover:bg-muted aria-pressed:bg-muted">{said}</button>
              ) : (
                <div title={step.description || undefined} style={at} className="absolute flex h-11 flex-col justify-center pl-9 pr-2">{said}</div>
              )}
              <span className="pointer-events-none absolute" style={{ left: x + SIDE, top: y + TOP }}>
                {step.state ? <Sign mark={step.state.mark} loose /> : <StepMark tool={step.tool} className="absolute -translate-1/2" />}
              </span>
            </div>
          );
        })}
      </div>
      </div>
    </div>
  );
}

const ROOM = { width: 40, height: 40 };

/** The same drawing without words, small enough for a row in a list. Its form is the workflow's own. */
export function FlowThumb({ steps, className }: { steps: Pick<MapStep, "name" | "dependsOn">[]; className?: string }) {
  const drawn = useMemo(() => {
    const map = layoutFlow(plainest(steps), { step: 40, words: 6 });
    const rows = Math.max(1, map.height / 40);
    // Squeezed into its box: how it parts and joins is what tells it from another one.
    const wide = map.width ? Math.min(1, (ROOM.width - 8) / map.width) : 1, high = Math.min(14, (ROOM.height - 12) / rows) / 40;
    const place = ({ x, y }: { x: number; y: number }) => ({ x: (x - map.width / 2) * wide, y: (y - map.height / 2) * high });
    const small = (points: { x: number; y: number }[]) => points.map(place).map(({ x, y }, i, all) => {
      if (!i) return `M${x} ${y}`;
      const middle = (all[i - 1].y + y) / 2;
      return `C${all[i - 1].x} ${middle} ${x} ${middle} ${x} ${y}`;
    }).join("");
    const end = Math.max(5, 14 - (map.height * high) / 2);
    return [
      ...map.streams.map(({ from, to, via }) => small([map.at.get(from)!, ...via, map.at.get(to)!])),
      ...[...map.first].map((name) => { const { x, y } = place(map.at.get(name)!); return `M${x} ${y - end}V${y}`; }),
      ...[...map.last].map((name) => { const { x, y } = place(map.at.get(name)!); return `M${x} ${y}V${y + end}`; }),
    ].join("");
  }, [steps]);
  return <svg aria-hidden viewBox={`${-ROOM.width / 2} ${-ROOM.height / 2} ${ROOM.width} ${ROOM.height}`} className={cn("flow-thumb size-10 shrink-0", className)}><path d={drawn} /></svg>;
}
