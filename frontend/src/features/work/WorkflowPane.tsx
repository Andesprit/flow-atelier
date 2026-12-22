import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Bot, ChevronRight, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLaunchPreview } from "@/features/dashboard/components/launch-preview";
import { hintStr, inputDefault, submittedInputs, type Conduit } from "@/types/conduit";
import { open, startRun, tellAgent } from "./actions";
import { api, reason } from "./api";
import { loadWorkflows, useData } from "./data";

/** Choose one of the folder's workflows, fill in its inputs and run it here. */
export function WorkflowPane({ space, pane, name, again }: { space: string; pane: string; name: string; again?: string }) {
  const [found, setFound] = useState<Conduit[]>();
  const [error, setError] = useState("");
  const stamp = useData((s) => s.stamp);
  useEffect(() => {
    let active = true;
    loadWorkflows(space).then(
      (list) => { if (active) { setFound(list); setError(""); } },
      (caught) => active && setError(reason(caught)),
    );
    return () => { active = false; };
  }, [space, stamp]);

  const [given, setGiven] = useState<{ run: string; inputs: Record<string, string> }>();
  useEffect(() => {
    if (!again) return;
    let active = true;
    // Without them the form still works, just empty.
    api.launchedWith(again).catch(() => ({ inputs: {} })).then(({ inputs }) => active && setGiven({ run: again, inputs }));
    return () => { active = false; };
  }, [again]);

  const chosen = found?.find((conduit) => conduit.name === name);
  const inputs = !again ? {} : given?.run === again ? given.inputs : undefined;
  const show = (ref: string) => open(space, { kind: "workflow", ref }, { pane });
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl p-6">
        {error && <p role="alert" className="text-body text-destructive">{error}</p>}
        {!found && !error && <p role="status" className="text-body text-muted-foreground">Reading workflows…</p>}
        {found && !chosen && (
          <>
            <h2 className="font-display text-head">Workflows</h2>
            <p className="mb-4 mt-1 text-body text-muted-foreground">
              {name ? `${name} is not in this folder.` : "Steps that run the same way each time: agents, commands and your approval."}
            </p>
            <ul className="border-t border-border">
              {found.map((conduit) => (
                <li key={conduit.name} className="border-b border-border">
                  <button type="button" onClick={() => show(conduit.name)}
                    className="flex min-h-12 w-full items-center gap-3 px-1 py-2 text-left hover:bg-muted/50">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{conduit.name}</span>
                      <span className="line-clamp-2 text-label text-muted-foreground">{conduit.description}</span>
                    </span>
                    <span className="shrink-0 text-label tabular-nums text-muted-foreground">
                      {conduit.tasks.length} step{conduit.tasks.length === 1 ? "" : "s"}
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void tellAgent(space,
                "Write an Atelier workflow for this project in .atelier/conduits/<name>/conduit.yaml. Run `atelier check <name>` until it passes.\n\nIt should: ", "new")}>
                <Bot className="size-3.5" /> Write one with an agent
              </Button>
              <Button asChild size="sm" variant="ghost"><Link to="/designer">Open the designer</Link></Button>
            </div>
          </>
        )}
        {chosen && inputs && <Launch key={`${chosen.name} ${again}`} conduit={chosen} given={inputs} space={space} pane={pane} onBack={() => show("")} />}
      </div>
    </div>
  );
}

function Launch({ conduit, given, space, pane, onBack }: {
  conduit: Conduit; given: Record<string, string>; space: string; pane: string; onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const preview = useLaunchPreview(conduit, space, false, true);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setBusy(true);
    if (!(await startRun(space, conduit.name, submittedInputs(conduit, values), preview.data?.launchDigest, { pane }))) {
      setBusy(false);
    }
  };
  return (
    <form autoComplete="off" onSubmit={submit}>
      <button type="button" onClick={onBack} className="mb-3 inline-flex min-h-8 items-center gap-1.5 rounded-sm text-body text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5" /> Workflows
      </button>
      <h2 className="font-display text-head">{conduit.name}</h2>
      {conduit.description && <p className="mt-1 whitespace-pre-wrap text-body text-muted-foreground">{conduit.description}</p>}
      <div className="mt-6 grid gap-4">
        {Object.entries(conduit.inputs).map(([name, hint], index) => (
          <label key={name} className="grid gap-1 text-body">
            <span className="font-medium">{name}</span>
            {hintStr(hint) && <span className="text-label text-muted-foreground">{hintStr(hint)}</span>}
            <textarea name={name} rows={1} autoFocus={index === 0} required={inputDefault(hint) == null} placeholder={inputDefault(hint)}
              defaultValue={given[name] === inputDefault(hint) ? "" : given[name]}
              className="field-sizing-content max-h-60 min-h-10 resize-y rounded-sm border border-border-strong bg-background px-2.5 py-2 text-sm outline-none focus:border-primary" />
          </label>
        ))}
      </div>
      {preview.panel}
      <Button type="submit" className="mt-5" disabled={busy || !preview.ready}>
        <Play className="size-3.5" /> {busy ? "Starting…" : "Run"}
      </Button>
    </form>
  );
}
