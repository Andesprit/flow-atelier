import { useId, useRef } from "react";
import { ChevronDown } from "lucide-react";
import type { InteractionPolicy } from "@/types/conduit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { interactionError, needsSupervisor } from "../interaction-policy";
import { TEXT } from "@/components/ui/field";

const modeLabels = {
  human: "Always ask me",
  supervisor: "Another agent decides",
  hybrid: "Another agent, which can ask me",
  approve_all: "Allow everything",
} as const;
const questionModes = ["human", "supervisor", "hybrid"] as const;
const permissionModes = ["approve_all", ...questionModes] as const;
const labelClass = "text-foreground";

export function InteractionSettings({ value, onChange }: {
  value?: InteractionPolicy | null;
  onChange: (value: InteractionPolicy | null) => void;
}) {
  const id = useId();
  const previousPolicy = useRef<InteractionPolicy | null>(null);
  const previousSupervisor = useRef<InteractionPolicy["supervisor"]>(null);
  const supervised = needsSupervisor(value);
  const error = interactionError(value);
  const update = (patch: Partial<InteractionPolicy>) => {
    const next: InteractionPolicy = { questions: "human", permissions: "approve_all", ...value, ...patch };
    if (next.supervisor) previousSupervisor.current = next.supervisor;
    if (needsSupervisor(next)) {
      next.supervisor ??= previousSupervisor.current ?? { tool: "harness:codex", instructions: "" };
    } else {
      // Inactive supervisor settings must not block a human-only policy save.
      delete next.supervisor;
    }
    onChange(next);
  };

  return (
    <details className="group px-5 py-3">
      <summary className="-mx-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-sm px-2 py-1 transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-item font-semibold">Who answers the agents</span>
          <span className="block text-label text-muted-foreground">
            {value ? <>
              <span className="block">Questions: {modeLabels[value.questions]}</span>
              <span className="block">Permissions: {modeLabels[value.permissions]}</span>
            </> : "Each step decides for itself"}
          </span>
          {error && <span className="block text-label text-destructive">Check the name of the agent</span>}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden />
      </summary>
      <div className="grid gap-4 pt-3 pb-2" role="group" aria-label="Who answers the agents">
        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-body pointer-coarse:min-h-11">
          <input type="checkbox"
            checked={!!value} aria-describedby={`${id}-scope`}
            onChange={(e) => {
              if (e.target.checked) onChange(previousPolicy.current ?? { questions: "human", permissions: "approve_all" });
              else { previousPolicy.current = value ?? null; onChange(null); }
            }} />
          The same for all of its agents
        </label>
        <p id={`${id}-scope`} className="-mt-2 text-label leading-snug text-muted-foreground">
          {value ? "Steps that ask you a question stay as they are."
            : "What an agent asks to do is allowed without a question."}
        </p>
        {value && <>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-questions`} className={labelClass}>Questions</Label>
            <Select value={value.questions} onValueChange={(mode) => {
              const valid = questionModes.find((option) => option === mode);
              if (valid) update({ questions: valid });
            }}>
              <SelectTrigger id={`${id}-questions`}><SelectValue /></SelectTrigger>
              <SelectContent>{questionModes.map((mode) => (
                <SelectItem key={mode} value={mode}>{modeLabels[mode]}</SelectItem>
              ))}</SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-permissions`} className={labelClass}>Permissions</Label>
            <Select value={value.permissions} onValueChange={(mode) => {
              const valid = permissionModes.find((option) => option === mode);
              if (valid) update({ permissions: valid });
            }}>
              <SelectTrigger id={`${id}-permissions`}><SelectValue /></SelectTrigger>
              <SelectContent>{permissionModes.map((mode) => (
                <SelectItem key={mode} value={mode}>{modeLabels[mode]}</SelectItem>
              ))}</SelectContent>
            </Select>
          </div>
          {supervised && <>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-harness`} className={labelClass}>Agent that decides</Label>
              <Input id={`${id}-harness`} value={value.supervisor?.tool ?? ""}
                placeholder="harness:codex" autoComplete="off" spellCheck={false}
                aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
                onChange={(e) => update({ supervisor: { ...value.supervisor, tool: e.target.value } })} />
              {error && <p id={`${id}-error`} role="status" className="text-label text-destructive">{error}</p>}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-instructions`} className={labelClass}>What to go by</Label>
              <textarea id={`${id}-instructions`} className={TEXT}
                value={value.supervisor?.instructions ?? ""}
                placeholder="Which decisions should it make?"
                onChange={(e) => update({ supervisor: {
                  ...value.supervisor, tool: value.supervisor?.tool ?? "harness:codex", instructions: e.target.value,
                } })} />
            </div>
            <p className="text-label leading-snug text-muted-foreground">
              It reads the conversation first. When it cannot decide, the step stops, or the question comes to you if it can ask you.
            </p>
          </>}
        </>}
      </div>
    </details>
  );
}
