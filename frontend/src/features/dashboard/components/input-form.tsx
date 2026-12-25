import { type FormEvent, useState } from "react";
import type { Conduit } from "@/types/conduit";
import { inputDefault, inputHint, submittedInputs } from "@/types/conduit";
import type { ScheduleConfig } from "@/types/schedule";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Play, Clock } from "lucide-react";
import { useLaunchPreview } from "./launch-preview";
import { loadRunPath, saveRunPath } from "@/services/api/conduit-run-path";
import { ScheduleDialog } from "./schedule-dialog";

interface Props {
  conduit: Conduit;
  onRun: (inputs: Record<string, string>, runPath: string, launchDigest?: string) => void;
  onSchedule?: (inputs: Record<string, string>, config: ScheduleConfig, scheduleConduitName?: string, runPath?: string, launchDigest?: string) => void;
}

const BIG = "h-10 text-body pointer-coarse:h-11";

export function InputForm(props: Props) {
  const { conduit } = props;
  const key = conduit.recipeScope || JSON.stringify([conduit.runPath, conduit.name]);
  return <ProjectForm key={key} {...props} />;
}

function ProjectForm({ conduit, onRun, onSchedule }: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [schedulerOpen, setSchedulerOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const scope = conduit.recipeScope;
  const [remember, setRemember] = useState(() => loadRunPath(scope) !== null);
  const [runPath, setRunPath] = useState(() => loadRunPath(scope) ?? conduit.runPath ?? "");
  const preview = useLaunchPreview(conduit, runPath);
  const [storageError, setStorageError] = useState(false);

  const persist = (enabled: boolean, path: string) => {
    if (!scope) return;
    const saved = saveRunPath(scope, enabled ? path : null);
    setStorageError(!saved);
    setRemember(enabled && saved);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!runPath.trim()) errs.runPath = "It needs a folder";
    for (const [name, hint] of Object.entries(conduit.inputs)) {
      if (!values[name]?.trim() && inputDefault(hint) == null) errs[name] = "Required";
    }
    if (Object.keys(errs).length) { setErrors(errs); return; }
    setErrors({});
    if (!preview.ready) return;
    const inputs = submittedInputs(conduit, values);
    if (preview.data) onRun(inputs, preview.data.runPath, preview.data.launchDigest);
    else onRun(inputs, runPath);
  };

  const said = (name: string) => errors[name] && <span className="text-destructive">{errors[name]}</span>;
  return (
    <form autoComplete="off" onSubmit={submit} data-testid="input-form" className="grid gap-5">
      {Object.entries(conduit.inputs).map(([name, hint]) => (
        <Field key={name} label={name} hint={<>{said(name)} {inputHint(hint)}</>}>
          <Input id={`input-${name}`} name={name} value={values[name] ?? ""} aria-invalid={!!errors[name]}
            onChange={(e) => setValues({ ...values, [name]: e.target.value })} placeholder={inputDefault(hint)} className={BIG} />
        </Field>
      ))}
      <div>
        <Field label="Folder" hint={said("runPath")}>
          <Input id="run-path" value={runPath} spellCheck={false} aria-invalid={!!errors.runPath} placeholder="/path/to/project"
            onChange={(e) => setRunPath(e.target.value)} onBlur={(e) => { if (remember) persist(true, e.target.value); }} className={BIG} />
        </Field>
        {scope && (
          <label className="mt-1.5 flex min-h-6 cursor-pointer items-center gap-2 text-label text-muted-foreground pointer-coarse:min-h-11">
            <input type="checkbox" checked={remember} onChange={(e) => persist(e.target.checked, runPath)} />
            Remember this folder in this tab
          </label>
        )}
        {storageError && <p role="status" className="text-label">Tab storage is unavailable.</p>}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!!runPath.trim() && !preview.ready} data-testid="run-conduit">
          <Play className="size-3.5" aria-hidden />
          Run workflow
        </Button>
        {onSchedule && (
          <Button type="button" variant="outline" data-testid="schedule-conduit" onClick={() => setSchedulerOpen(true)}>
            <Clock className="size-3.5" aria-hidden />
            Schedule
          </Button>
        )}
      </div>
      {preview.panel}

      {onSchedule && (
        <ScheduleDialog
          conduitName={conduit.name}
          defaultInputs={values}
          defaultRunPath={runPath}
          open={schedulerOpen}
          onOpenChange={setSchedulerOpen}
          onConfirm={(config, conduitName, inputs, runPath, digest) => onSchedule(inputs, config, conduitName, runPath, digest)}
        />
      )}
    </form>
  );
}
