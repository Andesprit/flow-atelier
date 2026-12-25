import type { ReactNode } from "react";
import { ChevronDown, Folder, FolderGit2, MessageSquare, Workflow } from "lucide-react";
import { cn } from "@/lib/cn";
import { chooseWorkflow, dropUnused, openChat, openLoose, workflowOf } from "./actions";
import { useData } from "./data";
import type { Session } from "./types";
import { Menu, type MenuItem } from "./ui";

/** The two ways to begin: talk with an agent, or run a workflow. */
export function Ways({ space, pane, chosen }: {
  space: string; pane: string;
  /** The flow that has not begun, or nothing while a workflow is being chosen. */
  chosen?: Session;
}) {
  const now = chosen && !workflowOf(chosen.harness) ? "chat" : "workflow";
  const way = (id: typeof now, icon: ReactNode, name: string, go: () => unknown) => (
    <button type="button" aria-pressed={now === id} onClick={async () => { if (id === "chat" && now === id) return; await go(); dropUnused(chosen); }}
      className={cn("inline-flex min-h-8 items-center gap-2 rounded-sm px-3.5 text-body transition-colors pointer-coarse:min-h-11 [&>svg]:size-3.5",
        now === id ? "bg-card font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
      {icon}{name}
    </button>
  );
  return (
    <div role="group" aria-label="How to begin" className="mx-auto mt-5 flex shrink-0 rounded-md bg-muted p-1">
      {way("chat", <MessageSquare />, "Chat", () => openChat(space, { pane }, true))}
      {way("workflow", <Workflow />, "Run a workflow", () => chooseWorkflow(space, { pane }))}
    </div>
  );
}

const choice = "inline-flex max-w-full items-baseline gap-1 rounded-sm underline decoration-border-strong decoration-1 underline-offset-4 hover:decoration-primary";
/** A name in a heading that opens a menu to choose another one. */
export function Choice({ name, title, ...menu }: { name: string; title: string; label: string; heading: string; items: (MenuItem | null)[] }) {
  return (
    <Menu {...menu}>
      <button type="button" title={title} className={choice}>
        <span className="truncate">{name}</span><ChevronDown className="size-4 shrink-0 self-center text-muted-foreground" />
      </button>
    </Menu>
  );
}

/** The folder to work in, while that can still change. */
export function FolderMenu({ space, name, heading, onPick }: { space: string; name: string; heading: string; onPick: (path: string) => void }) {
  const spaces = useData((s) => s.spaces) ?? [];
  const items = [
    ...spaces.flatMap((one) => [
      { path: one.path, label: one.name, icon: <Folder /> },
      ...one.worktrees.map((tree) => ({ path: tree.path, label: tree.branch ?? tree.name, hint: `A worktree of ${one.name}`, icon: <FolderGit2 /> })),
    ]).map(({ path, ...item }): MenuItem => ({ ...item, checked: path === space, onSelect: () => { if (path !== space) onPick(path); } })),
    ...(spaces.some((one) => one.name === "No project") ? []
      : [{ label: "No project", hint: "A folder of its own, for anything else", icon: <Folder />, onSelect: () => void openLoose(onPick) }]),
  ];
  return <Choice name={name} title="Choose another folder" label="Folder" heading={heading} items={items} />;
}
