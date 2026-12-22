import { useState, type ReactNode } from "react";
import { create } from "zustand";
import { toast } from "sonner";
import { AlarmClock, AlarmClockOff, Archive, ArchiveRestore, ClipboardCopy, CopyPlus, FolderDown, FolderInput, PencilLine, PictureInPicture2, Pin, PinOff, Split, Trash2, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { act, addTo, archive, bring, copyChat, deleteFlows, pin, rename, sideFlow, wake, workflowOf } from "./actions";
import { api } from "./api";
import { placeOf, useData } from "./data";
import { openWindow } from "./layout";
import { askMove } from "./Move";
import { askSnooze } from "./Snooze";
import { useWork } from "./store";
import type { Session, Worktree } from "./types";
import { copyText, isTouch, RenameBox, type MenuItem } from "./ui";

/** The flows chosen in the list, to do one thing with all of them. */
export const useChosen = create<{ ids: string[] }>(() => ({ ids: [] }));
export const toggleChosen = (id: string) =>
  useChosen.setState(({ ids }) => ({ ids: ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id] }));

const number = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
export function countOf(sessions: Session[]): string {
  const terminals = sessions.filter((s) => s.kind === "terminal").length;
  const flows = sessions.length - terminals;
  return [flows && number(flows, "flow"), terminals && number(terminals, "terminal")].filter(Boolean).join(" and ");
}

/** The ids of these flows and of all their subflows. */
function familyOf(flows: Session[]): Set<string> {
  const { sessions } = useWork.getState();
  const family = new Set(flows.map((flow) => flow.id));
  for (let found = 0; found < family.size;) {
    found = family.size;
    for (const s of sessions) if (s.parent && family.has(s.parent)) family.add(s.id);
  }
  return family;
}

/** The worktrees made here that these flows and their subflows work in, and nothing else does. */
function ownWorktrees(flows: Session[]): Worktree[] {
  const sessions = useWork.getState().sessions.filter((s) => s.kind === "agent");
  const family = familyOf(flows);
  const used = new Set(sessions.filter((s) => family.has(s.id)).map((s) => s.space));
  const others = new Set(sessions.filter((s) => !family.has(s.id)).map((s) => s.space));
  return (useData.getState().spaces ?? []).flatMap((space) => space.worktrees)
    .filter((tree) => tree.managed && used.has(tree.path) && !others.has(tree.path));
}

const useDeleting = create<{ asked: { sessions: Session[]; ask: string; trees: Worktree[]; after?: () => void } | null }>(() => ({ asked: null }));

/** Delete flows and close terminals, once the person agrees. */
export function askDelete(sessions: Session[], after?: () => void) {
  const [first] = sessions;
  const lasting = sessions.filter((s) => s.kind !== "terminal");
  const flows = familyOf(lasting).size - lasting.length;
  const those = `${sessions.length === 1 ? `“${first.title}”` : countOf(sessions)}${flows ? ` and ${sessions.length === 1 ? "its" : "their"} ${flows === 1 ? "subflow" : `${flows} subflows`}` : ""}`;
  const ask = lasting.length ? `Delete ${those}? This cannot be undone.`
    : sessions.length === 1 ? `Close ${first.title}? The program in it stops.` : `Close ${those}? The programs in them stop.`;
  const trees = ownWorktrees(lasting);
  if (trees.length) return useDeleting.setState({ asked: { sessions, ask, trees, after } });
  const quiet = !lasting.length && sessions.every((s) => s.state === "idle" || s.state === "ended");
  if (!quiet && !window.confirm(ask)) return;
  void deleteFlows(sessions);
  after?.();
}

/** Asks before flows with worktrees of their own go. One serves the whole page. */
export function DeleteDialog() {
  const asked = useDeleting((s) => s.asked);
  const [trees, setTrees] = useState(false);
  const close = () => { useDeleting.setState({ asked: null }); setTrees(false); };
  return (
    <Dialog open={!!asked} onOpenChange={(next) => !next && close()}>
      {asked && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{asked.sessions.length === 1 ? "Delete this flow" : "Delete these flows"}</DialogTitle>
            <DialogDescription>{asked.ask}</DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-2 text-body">
            <input type="checkbox" checked={trees} onChange={(e) => setTrees(e.target.checked)} className="mt-0.5 accent-primary" />
            <span className="min-w-0">Delete {asked.sessions.length === 1 ? "its" : "their"} {asked.trees.length === 1 ? "worktree" : `${asked.trees.length} worktrees`} too
              <span className="block break-words text-label text-muted-foreground">
                {asked.trees.map((tree) => tree.branch ?? tree.name).join(", ")}. Changes there that are not in a commit are lost. A branch with commits of its own stays.
              </span>
            </span>
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={() => { void deleteFlows(asked.sessions, trees); asked.after?.(); close(); }}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

async function copyWords(chat: string) {
  const said = await act(api.chatText(chat));
  if (!said) return;
  if (await copyText(said.text)) toast.success("The conversation is copied");
  // Some browsers copy only right after a touch, and reading it took too long.
  else toast("The conversation is ready", { action: { label: "Copy", onClick: () => void copyText(said.text) } });
}

/** What can be done with a flow, a run or a terminal, and the box for a new name while it is open. */
export function useSessionItems(session: Session | undefined): {
  items: (MenuItem | null)[]; rename: () => void; box: ReactNode;
} {
  const [renaming, setRenaming] = useState(false);
  if (!session) return { items: [], rename: () => {}, box: null };
  const lasts = session.kind !== "terminal";
  const items: (MenuItem | null)[] = [{ label: "Rename", icon: <PencilLine />, onSelect: () => setRenaming(true) }];
  if (session.kind === "agent" && !session.archived && !workflowOf(session.harness)) {
    items.push({
      label: "Ask on the side", hint: "In a subflow that knows this one", icon: <Split />,
      onSelect: () => void sideFlow(session.space, session.id),
    });
  }
  if (session.kind === "agent") {
    items.push({ label: "Make a copy", icon: <CopyPlus />, onSelect: () => void copyChat(session.space, session.id) });
    if (!session.archived && !workflowOf(session.harness) && session.title !== "New flow") {
      items.push({
        label: "Make a workflow of it", hint: "To run it again with other inputs", icon: <Workflow />,
        onSelect: () => addTo(session, "Make an Atelier workflow of what we did here, so that I can run it again with other inputs."),
      });
    }
    items.push({ label: "Copy as text", icon: <ClipboardCopy />, onSelect: () => void copyWords(session.id) });
  }
  if (session.kind === "agent" && !session.archived && !["working", "blocked"].includes(session.state)) {
    items.push({ label: "Move to another folder", icon: <FolderInput />, onSelect: () => askMove(session) });
    const place = placeOf(useData.getState().spaces, session.space);
    if (place?.worktree) {
      items.push({
        label: `Bring its work to ${place.space.name}`, hint: "All that this worktree has, not committed", icon: <FolderDown />,
        onSelect: () => void bring(place.space.path, session.space),
      });
    }
  }
  if (lasts && !isTouch()) items.push({ label: "Open in its own window", icon: <PictureInPicture2 />, onSelect: () => openWindow(session.id) });
  if (lasts && !session.archived && !session.parent) {
    items.push({
      label: session.pinned ? "Unpin" : "Pin to the top", icon: session.pinned ? <PinOff /> : <Pin />,
      onSelect: () => void pin(session, !session.pinned),
    });
  }
  if (session.kind === "agent" && !session.archived && !session.parent) {
    items.push(session.snoozed
      ? { label: "Bring it back now", icon: <AlarmClockOff />, onSelect: () => void wake(session) }
      : { label: "Snooze", icon: <AlarmClock />, onSelect: () => askSnooze(session) });
  }
  if (lasts) {
    items.push({
      label: session.archived ? "Move back" : "Archive",
      icon: session.archived ? <ArchiveRestore /> : <Archive />,
      onSelect: () => void archive([session], !session.archived),
    });
  }
  items.push(null, {
    label: lasts ? "Delete" : "Close", icon: <Trash2 />, danger: true,
    onSelect: () => askDelete([session]),
  });
  return {
    items,
    rename: () => setRenaming(true),
    box: renaming && (
      <RenameBox label="New name" value={session.title} onDone={(name) => {
        setRenaming(false);
        if (name) void rename(session, name);
      }} />
    ),
  };
}
