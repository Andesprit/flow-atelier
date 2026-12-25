import { useLaunchPreview } from "./launch-preview";
import { useState, useEffect } from "react";
import { Clock, Plus, X } from "lucide-react";
import type { ScheduleConfig } from "@/types/schedule";
import { inputDefault, inputHint, submittedInputs } from "@/types/conduit";
import { useConduits, getConduitSync } from "@/services/ConduitProvider";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CHOICE, Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { IconButton } from "@/features/work/ui";

interface Props {
  conduitName: string;
  defaultInputs?: Record<string, string>;
  defaultRunPath?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (
    config: ScheduleConfig,
    conduitName: string,
    inputs: Record<string, string>,
    runPath: string,
    launchDigest?: string,
  ) => void;
}

const DAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
] as const;

function localIsoDefault() {
  const d = new Date();
  d.setMinutes(d.getMinutes() + 60);
  d.setSeconds(0, 0);
  return toLocalIso(d).slice(0, 16);
}

function toLocalIso(datetimeLocal: string | Date) {
  const d = typeof datetimeLocal === "string" ? new Date(datetimeLocal) : datetimeLocal;
  const offsetMs = d.getTimezoneOffset() * 60000;
  const local = new Date(d.getTime() - offsetMs);
  const offsetMin = d.getTimezoneOffset();
  const sign = offsetMin <= 0 ? "+" : "-";
  const absOffset = Math.abs(offsetMin);
  const hh = String(Math.floor(absOffset / 60)).padStart(2, "0");
  const mm = String(absOffset % 60).padStart(2, "0");
  return local.toISOString().replace("Z", "") + sign + hh + ":" + mm;
}

export function ScheduleDialog({
  conduitName,
  defaultInputs,
  defaultRunPath,
  open,
  onOpenChange,
  onConfirm,
}: Props) {
  const { conduits } = useConduits();
  const [mode, setMode] = useState<"once" | "recurring">("once");
  const [runAt, setRunAt] = useState(localIsoDefault);
  const [selectedDays, setSelectedDays] = useState<number[]>([]);
  const [times, setTimes] = useState<string[]>(["09:00"]);
  const [name, setName] = useState("");

  const [selectedConduitName, setSelectedConduitName] = useState(conduitName);
  const [inputValues, setInputValues] = useState<Record<string, string>>(
    defaultInputs ?? {},
  );
  const [runPath, setRunPath] = useState(defaultRunPath ?? "");

  const selectedConduit = getConduitSync(selectedConduitName, conduits);
  const preview = useLaunchPreview(open ? selectedConduit : undefined, runPath, true);

  useEffect(() => {
    if (open) {
      setSelectedConduitName(conduitName);
      setInputValues(defaultInputs ?? {});
      setRunPath(defaultRunPath ?? "");
      setName("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleConduitSelect = (cName: string) => {
    setSelectedConduitName(cName);
    const c = getConduitSync(cName, conduits);
    setRunPath(c?.runPath ?? "");
    setInputValues(
      c ? Object.fromEntries(Object.keys(c.inputs).map((k) => [k, ""])) : {},
    );
  };

  const toggleDay = (day: number) => {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  };

  const updateTime = (index: number, value: string) => {
    setTimes((prev) => prev.map((t, i) => (i === index ? value : t)));
  };

  const addTime = () => setTimes((prev) => [...prev, ""]);

  const removeTime = (index: number) => {
    setTimes((prev) => prev.filter((_, i) => i !== index));
  };

  const handleConfirm = () => {
    if (!preview.ready) return;
    const base = {
      name: name || undefined,
      timezone: mode === "once" ? Intl.DateTimeFormat().resolvedOptions().timeZone : preview.data?.timezone,
    };
    const inputs = selectedConduit ? submittedInputs(selectedConduit, inputValues) : inputValues;
    if (mode === "once") {
      onConfirm(
        { ...base, mode: "once", runAt: toLocalIso(runAt) },
        selectedConduitName,
        inputs,
        preview.data?.runPath ?? runPath,
        preview.data?.launchDigest,
      );
    } else {
      onConfirm(
        {
          ...base,
          mode: "recurring",
          days: selectedDays,
          times: times.filter(Boolean),
        },
        selectedConduitName,
        inputs,
        preview.data?.runPath ?? runPath,
        preview.data?.launchDigest,
      );
    }
    onOpenChange(false);
  };

  const isValid =
    name.trim() !== "" &&
    preview.ready && !!runPath.trim() && !!selectedConduit &&
    Object.entries(selectedConduit.inputs).every(([key, hint]) => inputDefault(hint) != null || !!inputValues[key]?.trim()) &&
    (mode === "once"
      ? !!runAt
      : selectedDays.length > 0 && times.some((t) => t !== ""));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Schedule a workflow</DialogTitle>
          <DialogDescription>It runs on its own at the time you choose.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <Field label="Workflow">
            <select value={selectedConduitName} onChange={(e) => handleConduitSelect(e.target.value)} className={CHOICE}>
              <option value="" disabled>Choose one</option>
              {conduits.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
          </Field>
          {selectedConduit && Object.entries(selectedConduit.inputs).map(([inputName, hint]) => (
            <Field key={inputName} label={inputName} hint={inputHint(hint)}>
              <Input autoComplete="off" value={inputValues[inputName] ?? ""} placeholder={inputDefault(hint)}
                onChange={(e) => setInputValues((prev) => ({ ...prev, [inputName]: e.target.value }))} />
            </Field>
          ))}
          <Field label="Folder">
            <Input value={runPath} spellCheck={false} placeholder="/path/to/project" onChange={(e) => setRunPath(e.target.value)} />
          </Field>
          {preview.panel}

          <Field label="When" plain hint={mode === "once" ? "Browser time · " + Intl.DateTimeFormat().resolvedOptions().timeZone
            : "Scheduler time · " + (preview.data?.timezone ?? "check your computer")}>
            <div className="mb-3 flex gap-1 rounded-md bg-field p-1">
              {([["once", "One time"], ["recurring", "Every week"]] as const).map(([m, label]) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
                  className="h-8 flex-1 rounded-sm text-body font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm pointer-coarse:h-10">{label}</button>
              ))}
            </div>
            {mode === "once" ? <Input aria-label="Run at" type="datetime-local" value={runAt} onChange={(e) => setRunAt(e.target.value)} /> : (
              <div className="grid gap-3">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
                  {DAYS.map(({ value, label }) => (
                    <button key={value} type="button" aria-pressed={selectedDays.includes(value)} onClick={() => toggleDay(value)}
                      className="h-9 min-w-12 flex-1 rounded-sm border border-border text-label font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground pointer-coarse:h-11">{label}</button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {times.map((time, i) => (
                    <span key={i} className="flex items-center">
                      <Input type="time" aria-label={`Time ${i + 1}`} value={time} onChange={(e) => updateTime(i, e.target.value)} className="w-32" />
                      {times.length > 1 && <IconButton label={`Remove time ${i + 1}`} onClick={() => removeTime(i)}><X /></IconButton>}
                    </span>
                  ))}
                  <Button type="button" variant="ghost" size="sm" onClick={addTime} className="px-2 text-primary"><Plus className="size-3.5" aria-hidden />Add a time</Button>
                </div>
              </div>
            )}
          </Field>

          <Field label="Name of the schedule">
            <Input value={name} placeholder={selectedConduitName} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={handleConfirm} disabled={!isValid}>
            <Clock className="size-3.5" aria-hidden />
            Schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
