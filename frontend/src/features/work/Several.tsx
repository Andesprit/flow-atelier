import { useEffect, type MouseEvent } from "react";
import { Archive, ArchiveRestore, Pin, PinOff, Trash2, X } from "lucide-react";
import { useLayer } from "@/hooks/useLayer";
import { archive, pin } from "./actions";
import { askDelete, countOf, toggleChosen, useChosen } from "./SessionMenu";
import { useWork } from "./store";
import type { Session } from "./types";
import { IconButton, isTouch } from "./ui";

const none = () => { if (useChosen.getState().ids.length) useChosen.setState({ ids: [] }); };

/** What a click on a flow in the list means for the choice. False when it should open the flow. */
export function choose(event: MouseEvent<HTMLElement>, id: string): boolean {
  const { ids } = useChosen.getState();
  if (event.metaKey || event.ctrlKey || (ids.length && isTouch())) {
    toggleChosen(id);
    return true;
  }
  if (!event.shiftKey) {
    none();
    return false;
  }
  // All from the last one chosen, or the one that shows, to this one.
  const rows = [...event.currentTarget.closest("nav")!.querySelectorAll<HTMLElement>("[data-session]")];
  const from = rows.findIndex((row) => (ids.length ? row.dataset.session === ids[ids.length - 1] : row.hasAttribute("aria-current")));
  const to = rows.findIndex((row) => row.dataset.session === id);
  const between = from < 0 ? [id] : rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((row) => row.dataset.session!);
  // The one it began at stays last, so that another click with Shift starts there again.
  const start = from < 0 ? id : rows[from].dataset.session!;
  useChosen.setState({ ids: [...new Set([...ids, ...between])].filter((one) => one !== start).concat(start) });
  return true;
}

/** What can be done with the chosen flows, below the list. */
export function Several({ hidden }: { hidden?: boolean }) {
  const ids = useChosen((s) => s.ids);
  const sessions = useWork((s) => s.sessions);
  const chosen = sessions.filter((s) => ids.includes(s.id));
  useEffect(() => none, []);
  useEffect(() => {
    if (!ids.length) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) none(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ids]);
  useLayer(chosen.length > 0 && !hidden, none);
  // The last of them was deleted somewhere else.
  useEffect(() => { if (!chosen.length) none(); }, [chosen.length]);
  if (!chosen.length) return null;

  // What is done to a flow is done to its subflows too.
  const under = (session: Session): boolean => !!session.parent && (ids.includes(session.parent)
    || sessions.some((s) => s.id === session.parent && under(s)));
  const tops = chosen.filter((session) => !under(session));
  const lasting = tops.filter((session) => session.kind !== "terminal");
  const pinnable = lasting.filter((session) => !session.parent && !session.archived);
  const pinned = pinnable.every((session) => session.pinned);
  const back = lasting.every((session) => session.archived);
  const then = (work: () => unknown) => () => { work(); none(); };
  return (
    <div role="toolbar" aria-label="Chosen flows" className="flex min-h-9 shrink-0 items-center gap-0.5 border-t border-border bg-card pl-3 pr-1 text-body pointer-coarse:min-h-14 pointer-coarse:pb-[var(--safe-bottom)]">
      <span className="min-w-0 flex-1 truncate" role="status">{countOf(chosen)} chosen</span>
      {pinnable.length > 0 && (
        <IconButton label={pinned ? "Unpin them" : "Pin them to the top"} onClick={then(() => pinnable.forEach((s) => void pin(s, !pinned)))}>{pinned ? <PinOff /> : <Pin />}</IconButton>
      )}
      {lasting.length > 0 && (
        <IconButton label={back ? "Move them back" : "Archive them"} onClick={then(() => void archive(lasting, !back))}>{back ? <ArchiveRestore /> : <Archive />}</IconButton>
      )}
      <IconButton label={lasting.length ? "Delete them" : "Close them"} onClick={() => askDelete(tops, none)}><Trash2 /></IconButton>
      <IconButton label="Choose none" onClick={none}><X /></IconButton>
    </div>
  );
}
