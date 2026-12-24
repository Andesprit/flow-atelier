import { CHOICE, Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/** The project on the board that something belongs to, and the folder it runs in. */
export function WhereFields({ projects, projectId, onProject, runPath, onRunPath }: {
  projects: Array<{ id: string; name: string }>;
  projectId: string;
  /** Without it the project cannot change any more. */
  onProject?: (id: string) => void;
  runPath: string;
  onRunPath: (path: string) => void;
}) {
  return (
    <>
      <Field label="Folder" hint="It runs here.">
        <Input value={runPath} spellCheck={false} placeholder="/path/to/the/project" onChange={(e) => onRunPath(e.target.value)} />
      </Field>
      {onProject && projects.length > 1 && (
        <Field label="Project on the board">
          <select value={projectId} onChange={(e) => onProject(e.target.value)} className={CHOICE}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      )}
    </>
  );
}
