import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Bot, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { act, chooseWorkflow, openFile, openWorkflow, recipeOf, tellAgent } from "./actions";
import { FolderMenu, Ways } from "./Begin";
import { loadWorkflows, placeOf, useData } from "./data";
import { closePane, useLayout } from "./layout";
import { plural } from "./Steps";
import type { Space, WorkflowInfo } from "./types";
import { isFree, stepRows } from "./ui";

/** With more than this many there is a box to find one. */
const MANY = 8;

interface Group { title: string; home: string; found: WorkflowInfo[] }

/** What can run in a folder: its own workflows, those for every folder, and those of the other projects. */
function groupsOf(space: string, spaces: Space[], known: Record<string, WorkflowInfo[]>): Group[] {
  const here = known[space] ?? [], place = placeOf(spaces, space);
  const names = new Set(here.map((one) => one.name));
  return [
    { title: `In ${place?.name ?? "this folder"}`, home: space, found: here.filter((one) => one.source !== "global") },
    { title: "For every folder", home: space, found: here.filter((one) => one.source === "global") },
    ...spaces.filter((one) => one.path !== space).map((one) => ({
      title: `From ${one.name}`, home: one.path,
      // A worktree has the workflows of its project already.
      found: (known[one.path] ?? []).filter((w) => w.source === "project" && !w.error && !(one === place?.space && names.has(w.name))),
    })),
  ].filter((group) => group.found.length);
}

/** Choose a workflow and the folder to run it in. It opens as a flow that the workflow answers. */
export function WorkflowPane({ space, pane, focused }: { space: string; pane: string; focused?: boolean }) {
  const stamp = useData((s) => s.stamp);
  const spaces = useData((s) => s.spaces) ?? [];
  const known = useData((s) => s.workflows);
  const found = known[space];
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { void act(loadWorkflows(space)); }, [space, stamp]);
  const others = spaces.map((one) => one.path).filter((path) => path !== space).join("\n");
  useEffect(() => { for (const path of others ? others.split("\n") : []) loadWorkflows(path).catch(() => {}); }, [others]);
  useEffect(() => { if (focused && found && isFree()) list.current?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true }); }, [focused, !found]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = groupsOf(space, spaces, known);
  const many = all.reduce((sum, group) => sum + group.found.length, 0) > MANY;
  const words = query.trim().toLowerCase();
  const shown = !words ? all : all.map((group) => ({ ...group, found: group.found.filter((one) => `${one.name} ${one.description ?? ""}`.toLowerCase().includes(words)) }))
    .filter((group) => group.found.length);
  const goTo = (path: string) => {
    useLayout.getState().edit(space, (desk) => closePane(desk, pane));
    chooseWorkflow(path);
  };
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <Ways space={space} pane={pane} />
      <div className="mx-auto w-full max-w-2xl p-4 pb-10 pt-[min(9vh,5rem)]">
        <h2 className="text-center font-display text-head">
          Which workflow should run in <span className="whitespace-nowrap"><FolderMenu space={space} name={placeOf(spaces, space)?.name ?? "this folder"} heading="Where should it run?" onPick={goTo} />?</span>
        </h2>
        <p className="mb-5 mt-1.5 text-center text-body text-muted-foreground">Steps that run the same way each time: agents, commands and your approval.</p>
        {!found && <p role="status" className="text-body text-muted-foreground">Reading workflows…</p>}
        {found && (
          <div ref={list} onKeyDown={stepRows}>
            {many && <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a workflow" aria-label="Find a workflow"
              className="mb-4 h-10 w-full rounded-md border-[1.5px] border-border bg-field px-3.5 text-sm outline-none focus:border-flow pointer-coarse:h-11" />}
            {!all.length && <p className="rounded-md bg-field px-3.5 py-3 text-body text-muted-foreground">There is no workflow yet. Do the work once in a chat, then turn that flow into a workflow.</p>}
            {!!all.length && !shown.length && <p role="status" className="text-body text-muted-foreground">No workflow fits “{query.trim()}”.</p>}
            {shown.map((group) => (
              <section key={group.title} aria-label={group.title} className="mb-5">
                {(all.length > 1 || group.home !== space) && <h3 className="mb-1 font-sans text-label font-medium tracking-normal text-muted-foreground">{group.title}</h3>}
                <ul className="border-t border-border">
                  {group.found.map((workflow) => (
                    <li key={workflow.name} className="border-b border-border">
                      <button type="button" data-row="" onClick={() => (workflow.error ? openFile(space, recipeOf(workflow.name)) : void openWorkflow(space, workflow.name, { pane }, group.home))}
                        className="flex min-h-12 w-full items-center gap-3 px-1 py-2 text-left hover:bg-muted/50">
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{workflow.name}</span>
                          {workflow.error
                            ? <span className="block whitespace-pre-wrap break-words text-label text-destructive">{workflow.error}</span>
                            : <span className="line-clamp-2 text-label text-muted-foreground">{workflow.description}</span>}
                        </span>
                        {workflow.error ? <span className="shrink-0 text-label text-primary">Open the file</span> : (
                          <>
                            <span className="shrink-0 text-label tabular-nums text-muted-foreground">{plural(workflow.steps?.length ?? 0, "step")}</span>
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                          </>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void tellAgent(space,
                "Write an Atelier workflow for this project, in .atelier/conduits/<name>/conduit.yaml.\n\nIt should: ", "new")}>
                <Bot className="size-3.5" /> Write one with an agent
              </Button>
              <Button asChild size="sm" variant="ghost"><Link to="/designer">Open the designer</Link></Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
