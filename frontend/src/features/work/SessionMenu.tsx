import { useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, CopyPlus, PencilLine, Pin, PinOff, Split, Trash2 } from "lucide-react";
import { archive, closeSession, copyChat, pin, rename, sideFlow, workflowOf } from "./actions";
import type { Session } from "./types";
import { RenameBox, type MenuItem } from "./ui";

/** What can be done with a flow, a run or a terminal, and the box for a new name while it is open. */
export function useSessionItems(session: Session | undefined, flows = 0): {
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
  }
  if (lasts && !session.archived && !session.parent) {
    items.push({
      label: session.pinned ? "Unpin" : "Pin to the top", icon: session.pinned ? <PinOff /> : <Pin />,
      onSelect: () => void pin(session, !session.pinned),
    });
  }
  if (lasts) {
    items.push({
      label: session.archived ? "Move back" : "Archive",
      icon: session.archived ? <ArchiveRestore /> : <Archive />,
      onSelect: () => void archive(session, !session.archived),
    });
  }
  items.push(null, {
    label: lasts ? "Delete" : "Close", icon: <Trash2 />, danger: true,
    onSelect: () => {
      const ask = lasts ? `Delete “${session.title}”${flows ? ` and its ${flows === 1 ? "subflow" : `${flows} subflows`}` : ""}? This cannot be undone.` : `Close ${session.title}? The program in it stops.`;
      const quiet = !lasts && (session.state === "idle" || session.state === "ended");
      if (quiet || window.confirm(ask)) void closeSession(session);
    },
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
