import { type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { StepMark } from "@/features/flow/FlowMap";
import { TOOL_META } from "@/constants/tools";
import type { ToolType } from "@/types/conduit";

/** A list that opens beside a point of the canvas. */
export function PointMenu({ at, label, onClose, className, children }: {
  at: { x: number; y: number }; label: string; onClose: () => void; className?: string; children: ReactNode;
}) {
  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(); }}>
      <PopoverPrimitive.Anchor virtualRef={{ current: { getBoundingClientRect: () => new DOMRect(at.x, at.y, 0, 0) } }} />
      <PopoverContent align="start" side="right" sideOffset={8} aria-label={label}
        className={cn("max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-1", className)}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

const ROW = "flex w-full items-center gap-2.5 rounded-sm px-2 text-left text-body transition-colors hover:bg-muted focus-visible:bg-muted pointer-coarse:min-h-11";

/** What can do a step. */
export function StepKinds({ onPick }: { onPick: (tool: ToolType) => void }) {
  const row = (at: number, end?: number) => TOOL_META.slice(at, end);
  return (
    <>
      {row(0, 3).map((t) => (
        <button key={t.name} type="button" onClick={() => onPick(t.name)} className={cn(ROW, "min-h-12 py-1.5")}>
          <StepMark tool={t.name} />
          <span className="min-w-0">
            <span className="block font-medium leading-tight">{t.label}</span>
            <span className="block text-label leading-tight text-muted-foreground">{t.desc}</span>
          </span>
        </button>
      ))}
      <div className="flex items-center gap-2.5 px-2 pt-3 pb-1">
        <StepMark tool="harness:" />
        <span className="text-body font-medium">Agent</span>
      </div>
      <div className="grid grid-cols-2 pl-[34px]">
        {row(3).map((t) => (
          <button key={t.name} type="button" title={t.desc} onClick={() => onPick(t.name)} className={cn(ROW, "min-h-8")}>{t.label}</button>
        ))}
      </div>
    </>
  );
}

export type EdgeKind = "depends_on" | "match" | "not_match";

export const KINDS: { value: EdgeKind; label: string; hint: string }[] = [
  { value: "depends_on", label: "Always", hint: "Runs once that step is done" },
  { value: "match", label: "Only if it says", hint: "Runs when the output has the text" },
  { value: "not_match", label: "Unless it says", hint: "Runs when the output lacks the text" },
];

export function LineKinds({ current, onPick, onRemove }: { current: EdgeKind; onPick: (kind: EdgeKind) => void; onRemove: () => void }) {
  return (
    <>
      {KINDS.map(({ value, label, hint }) => (
        <button key={value} type="button" aria-pressed={value === current} onClick={() => onPick(value)} className={cn(ROW, "min-h-11 py-1 aria-pressed:bg-muted")}>
          <span>
            <span className="block font-medium leading-tight">{label}</span>
            <span className="block text-label leading-tight text-muted-foreground">{hint}</span>
          </span>
        </button>
      ))}
      <div role="separator" className="my-1 h-px bg-border" />
      <button type="button" onClick={onRemove} className={cn(ROW, "min-h-9 text-destructive")}><Trash2 className="size-3.5" aria-hidden /> Remove this line</button>
    </>
  );
}
