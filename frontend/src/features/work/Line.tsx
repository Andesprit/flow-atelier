import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { SessionState } from "./types";

/** What stands on the line beside a row: the person's message, or how a step goes. */
export type Mark = "you" | "done" | "work" | "ask" | "fail" | "stop" | "wait" | "dot";
/** How much of the flow a row has: all of it, from its mark on, down to its mark, to its end, or none yet. */
export type Line = "full" | "from" | "half" | "end" | "wait" | "none";

const SIGNS: Partial<Record<Mark, ReactNode>> = {
  done: <path d="m5.5 10.3 3 3 6-6.6" />, fail: <path d="m6.5 6.5 7 7m0-7-7 7" />, stop: <path d="M7 10h6" />,
};

export function Sign({ mark, label, beside, loose }: {
  mark: Mark; label?: string; beside?: boolean;
  /** It stands where it is put, and not on the line of a conversation. */
  loose?: boolean;
}) {
  return (
    <span data-mark={mark} data-beside={beside || undefined} data-loose={loose || undefined} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="flow-mark">
      {mark === "ask" ? "?" : SIGNS[mark] && <svg viewBox="0 0 20 20">{SIGNS[mark]}</svg>}
    </span>
  );
}

/**
 * A row of a conversation with its piece of the flow beside it. Each row draws only its own piece,
 * so that nothing has to be measured. `src/styles/flow.css` has the drawing.
 */
export function Row({ as: Tag = "div", mark, label, line = "full", side, className, children, ...rest }: HTMLAttributes<HTMLElement> & {
  as?: "div" | "li"; mark?: Mark;
  /** What the mark says to someone who does not see it. */
  label?: string;
  line?: Line;
  /** It is on a stream beside the flow. `out` is where that leaves the flow, `back` where it comes back. */
  side?: { out: boolean; back: boolean; ends: boolean };
}) {
  return (
    <Tag {...rest} data-line={line} className={cn("flow-row", side && "flow-side", side?.out && "flow-out", side?.back && "flow-back", side?.ends && "flow-ends", className)}>
      {side?.out && <Bend d="M0 0C0 17 32 11 32 28" />}
      {mark && <Sign mark={mark} label={label} beside={!!side} />}
      {children}
      {side?.back && <Bend d="M32 0C32 17 0 11 0 28" />}
    </Tag>
  );
}

const Bend = ({ d }: { d: string }) => (
  <svg aria-hidden viewBox="0 0 32 28" preserveAspectRatio="none" className="flow-bend"><path d={d} vectorEffect="non-scaling-stroke" /></svg>
);

type Shape = "chat" | "split" | "workflow";
/** The first and the second half of each: a chat goes straight on, one with subflows has a stream beside it, a workflow splits and joins. */
const SHAPES: Record<Shape, [string, string]> = {
  chat: ["M12 3V17", "M12 17V31"],
  split: ["M9 3V17M9 6C9 12 17 9 17 15V17", "M9 17V31M17 17V19C17 25 9 22 9 28"],
  workflow: ["M12 3V6C12 12 6 10 6 17M12 6C12 12 18 10 18 17", "M6 17C6 24 12 22 12 28V31M18 17C18 24 12 22 12 28"],
};

/** Which of the eight trees a flow is, in a theme with trees. It stays the same one. */
const treeOf = (id: string) => [...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 997, 7) % 8;

/** A flow in the list, drawn small: its form says what it is, and how far the colour goes how it is doing. */
export function FlowShape({ id, shape, state, ended, label }: { id: string; shape: Shape; state: SessionState; ended?: string | null; label: string }) {
  const [first, second] = SHAPES[shape];
  const over = state === "idle" || state === "ended" ? { failed: "failed", cancelled: "stopped", end_turn: "read" }[ended ?? ""] ?? "new" : state;
  return (
    <svg role="img" aria-label={label} viewBox="0 0 24 34" data-shape={over} className="flow-shape" style={{ "--tree": treeOf(id) } as CSSProperties}>
      <path d={second} /><path d={first} data-first="" />
      {over !== "read" && over !== "new" && <circle cx={shape === "split" ? 9 : 12} cy={over === "done" ? 29 : 17} r={over === "blocked" ? 4.6 : 3.6} />}
    </svg>
  );
}
