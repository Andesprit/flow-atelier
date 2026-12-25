import { useLaunchPreview } from "@/features/dashboard/components/launch-preview";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { PushToggle } from "@/features/dashboard/components/push-toggle";
import { CHOICE, Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { BASE_URL, fetchJson, forgetToken } from "@/services/client";
import { inputDefault, inputHint, submittedInputs, type Conduit } from "@/types/conduit";

const BIG = `${CHOICE} h-11`;
const get = { method: "GET" };

export default function Launch() {
  const [projects, setProjects] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const [project, setProject] = useState("");
  const [conduits, setConduits] = useState<Conduit[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [online, setOnline] = useState(navigator.onLine);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const lastLaunch = useRef({ form: "", id: "" });
  const navigate = useNavigate();
  const conduit = conduits.find((item) => item.name === selected);
  const preview = useLaunchPreview(conduit, project, false, true);

  useEffect(() => {
    let active = true;
    fetchJson<string[]>(`${BASE_URL}/mobile/projects`, undefined, get).then((paths) => {
      if (!active) return;
      setProjects(paths);
      setProject(paths[0] ?? "");
      if (!paths.length) setLoading(false);
    }).catch((e) => { if (active) { setError(e.message); setLoading(false); } });
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      active = false;
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (!project) return;
    let active = true;
    setLoading(true);
    setError("");
    fetchJson<Conduit[]>(`${BASE_URL}/mobile/conduits?project=${encodeURIComponent(project)}`,
      undefined, get).then((items) => {
      if (!active) return;
      setConduits(items);
      setSelected(items[0]?.name ?? "");
    }).catch((e) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [project]);

  function chooseProject(path: string) {
    setConduits([]);
    setSelected("");
    lastLaunch.current.form = "";
    setLoading(Boolean(path));
    setFolder(path);
    setProject(path);
    setError("");
  }

  async function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!conduit || !online || !preview.ready || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    const values = Object.fromEntries(Object.keys(conduit.inputs).map((name) => [name, String(fields.get(name) ?? "")]));
    try {
      const inputs = submittedInputs(conduit, values);
      const form = JSON.stringify([project, conduit.name, inputs, preview.data?.launchDigest]);
      if (lastLaunch.current.form !== form) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        lastLaunch.current = { form, id: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
      }
      const result = await fetchJson<{ flowId: string }>(`${BASE_URL}/mobile/runs`, {
        conduitName: conduit.name, runPath: project, inputs, launchId: lastLaunch.current.id,
        launchDigest: preview.data?.launchDigest,
        confirmedFolder: projects.includes(project) ? undefined : project,
      });
      navigate(`/runs/${encodeURIComponent(result.flowId)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "It could not start");
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-xl gap-5 px-4 py-6">
      <h1 className="text-head font-semibold leading-tight">Run a workflow</h1>
      <Field label="Project">
        <select className={BIG} disabled={busy || (!project && !projects.length)}
          value={project} onChange={(e) => chooseProject(e.target.value)}>
          {projects.map((path) => <option key={path}>{path}</option>)}
          {project && !projects.includes(project) && <option>{project}</option>}
          <option value="">Another folder…</option>
        </select>
      </Field>
      {!project && !loading && (
        <form className="flex items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          const path = folder.trim();
          if (path && window.confirm(`Use ${path}? Its own workflows will run on that computer.`)) {
            chooseProject(path);
          }
        }}>
          <div className="min-w-0 flex-1">
            <Field label="Folder on that computer">
              <Input className="h-11" required value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/path/to/project" />
            </Field>
          </div>
          <Button variant="outline" className="h-11">Use folder</Button>
        </form>
      )}
      {!online && <p role="status">You are offline. Connect again to start a run.</p>}
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
      {loading && <p role="status" className="text-muted-foreground">Reading the workflows…</p>}
      {project && !loading && !error && !conduits.length && (
        <p>
          This project has no workflows. Run <code>atelier init</code> in its folder for some to begin with, or{" "}
          <code>atelier create NAME</code> for a new one, then load this page again.
        </p>
      )}
      {conduits.length > 0 && (
        <Field label="Workflow">
          <select className={BIG} value={selected} disabled={busy} onChange={(e) => setSelected(e.target.value)}>
            {conduits.map((item) => <option key={item.name}>{item.name}</option>)}
          </select>
        </Field>
      )}
      {conduit && (
        <form autoComplete="off" key={conduit.recipeScope ?? (project + "/" + conduit.name)} onSubmit={launch} className="grid gap-5">
          {conduit.description && <p className="text-body text-muted-foreground">{conduit.description}</p>}
          {Object.entries(conduit.inputs).map(([name, hint]) => (
            <Field key={name} label={name} hint={inputHint(hint)}>
              <Input className="h-11" name={name} required={inputDefault(hint) == null} placeholder={inputDefault(hint)} />
            </Field>
          ))}
          {preview.panel}
          <Button type="submit" className="h-11" disabled={!online || busy || !preview.ready}>{busy ? "Starting…" : "Run workflow"}</Button>
        </form>
      )}
      <PushToggle />
      <Button variant="ghost" className="text-muted-foreground" onClick={() => forgetToken().catch((e) => setError(e.message))}>Sign out of this computer</Button>
    </div>
  );
}
