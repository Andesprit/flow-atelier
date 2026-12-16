import { type FormEvent, useState } from "react";
import type { Conduit } from "@/types/conduit";
import { hintStr, inputDefault, inputHint, submittedInputs } from "@/types/conduit";
import type { ScheduleConfig } from "@/types/schedule";
import { Button } from "@/components/ui/button";
import { Play, Clock } from "lucide-react";
import { useLaunchPreview } from "./launch-preview";
import { loadRunPath, saveRunPath } from "@/services/api/conduit-run-path";
import { ScheduleDialog } from "./schedule-dialog";

interface Props {
  conduit: Conduit;
  onRun: (inputs: Record<string, string>, runPath: string, launchDigest?: string) => void;
  onSchedule?: (inputs: Record<string, string>, config: ScheduleConfig, scheduleConduitName?: string, runPath?: string, launchDigest?: string) => void;
}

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
    if (!runPath.trim()) errs.runPath = "Working directory is required";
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

  return (
    <form autoComplete="off" onSubmit={submit} data-testid="input-form" className="mt-10">
      <h2 className="mb-3 font-display text-panel text-foreground">Run path</h2>

      <div className="border-t border-border/60">
        {/* The 140px label column was unconditional: at 390px it left 146px of
            width for a filesystem path. Labels stack above the field below sm. */}
        <div className="grid grid-cols-1 items-start gap-1 border-b border-border/50 py-4 sm:grid-cols-[140px_1fr] sm:gap-6">
          <label htmlFor="run-path" className="flex items-center font-mono text-label uppercase tracking-[0.12em] text-foreground sm:h-11">
            working directory
          </label>
          <div>
            <input
              id="run-path"
              value={runPath}
              onChange={(e) => setRunPath(e.target.value)}
              onBlur={e => { if (remember) persist(true, e.target.value); }}
              aria-invalid={!!errors.runPath}
              aria-describedby={errors.runPath ? "run-path-error" : undefined}
              className="h-11 w-full border-0 border-b border-border-strong bg-transparent font-mono text-data text-foreground focus:border-primary"
              placeholder="/path/to/project"
            />
            {scope && <label className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" checked={remember} onChange={e => persist(e.target.checked, runPath)} />
              Remember this folder in this tab
            </label>}
            {storageError && <div role="status">Tab storage is unavailable.</div>}
            {errors.runPath && <div id="run-path-error" className="mt-1 font-mono text-mini text-destructive">{errors.runPath}</div>}
          </div>
        </div>
      </div>

      {preview.panel}
      {Object.keys(conduit.inputs).length > 0 && (
      <>
        <h2 className="mt-8 mb-3 font-display text-panel text-foreground">
          Inputs for <span className="font-mono text-data">{conduit.name}</span>
        </h2>

        <div className="border-t border-border/60">
          {Object.entries(conduit.inputs).map(([name, hint]) => (
          <div
            key={name}
            className="grid grid-cols-1 items-start gap-1 border-b border-border/50 py-4 sm:grid-cols-[140px_1fr] sm:gap-6"
          >
            <div>
              <label htmlFor={`input-${name}`} className="font-mono text-label uppercase tracking-[0.12em] text-foreground">
                {name}
              </label>
              <div className="mt-1 text-label text-muted-foreground">
                {inputHint(hint)}
              </div>
            </div>
            <div>
              <input
                id={`input-${name}`}
                name={name}
                value={values[name] ?? ""}
                onChange={(e) => setValues({ ...values, [name]: e.target.value })}
                aria-invalid={!!errors[name]}
                aria-describedby={errors[name] ? `input-${name}-error` : undefined}
                className="h-11 w-full border-0 border-b border-border-strong bg-transparent font-mono text-data text-foreground focus:border-primary"
                placeholder={inputDefault(hint) ?? hintStr(hint)}
              />
              {errors[name] && <div id={`input-${name}-error`} className="mt-1 font-mono text-mini text-destructive">{errors[name]}</div>}
            </div>
          </div>
        ))}
      </div>
      </>
      )}
      {/* Glyph icons (◷ ▸) used to sit inside the accessible name, so the
          primary action announced as "black right-pointing small triangle, run
          conduit". lucide is already the app's icon set; these are aria-hidden.
          Default size, not sm: this is the product's primary action. */}
      <div className="flex flex-wrap justify-end gap-2 pt-8">
        {onSchedule && (
          <Button
            type="button"
            variant="outline"
            data-testid="schedule-conduit"
            onClick={() => setSchedulerOpen(true)}
          >
            <Clock className="size-3.5" aria-hidden />
            schedule
          </Button>
        )}
        <Button type="submit" disabled={!!runPath.trim() && !preview.ready} data-testid="run-conduit">
          <Play className="size-3.5" aria-hidden />
          run conduit
        </Button>
      </div>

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
