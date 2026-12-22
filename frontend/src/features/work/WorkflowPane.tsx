import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Bot, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { act, openFile, openWorkflow, recipeOf, tellAgent } from "./actions";
import { loadWorkflows, useData } from "./data";
import { plural } from "./Steps";
import { isFree, stepRows } from "./ui";

/** Choose one of the folder's workflows. It opens as a chat that the workflow answers. */
export function WorkflowPane({ space, pane, focused }: { space: string; pane: string; focused?: boolean }) {
  const stamp = useData((s) => s.stamp);
  useEffect(() => { void act(loadWorkflows(space)); }, [space, stamp]);
  const found = useData((s) => s.workflows[space]);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { if (focused && found && isFree()) list.current?.querySelector("button")?.focus({ preventScroll: true }); }, [focused, !found]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl p-6">
        <h2 className="font-display text-head">Workflows</h2>
        <p className="mb-4 mt-1 text-body text-muted-foreground">Steps that run the same way each time: agents, commands and your approval.</p>
        {!found && <p role="status" className="text-body text-muted-foreground">Reading workflows…</p>}
        {found && (
          <>
            <ul ref={list} onKeyDown={stepRows} className="border-t border-border">
              {found.map((workflow) => (
                <li key={workflow.name} className="border-b border-border">
                  <button type="button" data-row="" onClick={() => (workflow.error ? openFile(space, recipeOf(workflow.name)) : void openWorkflow(space, workflow.name, { pane }))}
                    className="flex min-h-12 w-full items-center gap-3 px-1 py-2 text-left hover:bg-muted/50">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{workflow.name}</span>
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
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void tellAgent(space,
                "Write an Atelier workflow for this project, in .atelier/conduits/<name>/conduit.yaml.\n\nIt should: ", "new")}>
                <Bot className="size-3.5" /> Write one with an agent
              </Button>
              <Button asChild size="sm" variant="ghost"><Link to="/designer">Open the designer</Link></Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
