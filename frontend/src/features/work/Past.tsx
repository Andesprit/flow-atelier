import { useEffect, useState } from "react";
import { create } from "zustand";
import { History } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act, loadAgents, open, usePrefs } from "./actions";
import { api, reason, type PastTalk } from "./api";
import { placeOf, useData } from "./data";
import { ago, isTouch } from "./ui";

const useAsked = create<{ space: string | null }>(() => ({ space: null }));
/** Show the conversations agents had in a folder outside Atelier. */
export const showPast = (space: string) => useAsked.setState({ space });

/** Take one of them in as a flow. One dialog serves the whole page. */
export function PastDialog() {
  const space = useAsked((s) => s.space);
  const close = () => useAsked.setState({ space: null });
  return (
    <Dialog open={!!space} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-2xl">{space && <Past key={space} space={space} onClose={close} />}</DialogContent>
    </Dialog>
  );
}

function Past({ space, onClose }: { space: string; onClose: () => void }) {
  const place = placeOf(useData((s) => s.spaces), space);
  const [talks, setTalks] = useState<(PastTalk & { harness: string })[]>([]);
  const [asking, setAsking] = useState<string[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [opening, setOpening] = useState("");

  useEffect(() => {
    let active = true;
    void loadAgents().then((agents) => {
      const names = agents.filter((agent) => agent.available && agent.installed).map((agent) => agent.id);
      if (!active) return;
      setAsking(names);
      for (const harness of names) {
        api.past(space, harness).then(
          (found) => active && setTalks((was) => [...was, ...found.map((talk) => ({ ...talk, harness }))].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))),
          (error) => active && setFailed((was) => [...was, `${harness}: ${reason(error)}`]),
        ).finally(() => active && setAsking((was) => was!.filter((name) => name !== harness)));
      }
    }, (error) => { setAsking([]); setFailed([reason(error)]); });
    return () => { active = false; };
  }, [space]);

  const take = async ({ harness, id, title }: PastTalk & { harness: string }) => {
    setOpening(id);
    const session = await act(api.openPast({ space, harness, id, title, level: usePrefs.getState().level }));
    setOpening("");
    if (!session) return;
    onClose();
    open(space, { kind: "chat", ref: session.id });
  };
  const wanted = query.trim().toLowerCase();
  const shown = talks.filter((talk) => `${talk.title} ${talk.harness}`.toLowerCase().includes(wanted));
  return (
    <>
      <DialogHeader>
        <DialogTitle>Earlier conversations</DialogTitle>
        <DialogDescription>
          What you did with agents in {place?.name ?? "this folder"} outside Atelier. Open one to go on with it here. Close it in the terminal first, so that two do not write to it.
        </DialogDescription>
      </DialogHeader>
      {talks.length > 8 && <Input value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={!isTouch()} aria-label="Find a conversation" placeholder="Find a conversation" />}
      <ul className="-mx-2 max-h-[50vh] overflow-y-auto">
        {shown.map((talk) => (
          <li key={talk.id}>
            <button type="button" disabled={!!opening} onClick={() => void take(talk)}
              className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2 text-left text-body hover:bg-muted disabled:opacity-60 pointer-coarse:min-h-11">
              <History className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{talk.title || "No title"}</span>
              <span className="shrink-0 text-label text-muted-foreground">{opening === talk.id ? "Opening…" : talk.harness}</span>
              <span className="w-8 shrink-0 text-right text-label tabular-nums text-muted-foreground">{talk.updatedAt && ago(talk.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
      <p role="status" className="text-body text-muted-foreground">
        {!asking ? "Looking…" : asking.length ? `Asking ${asking.join(", ")}…` : !shown.length && (wanted ? "Nothing matches." : "There are none in this folder.")}
      </p>
      {failed.map((why) => <p key={why} className="break-words text-label text-muted-foreground">{why}</p>)}
    </>
  );
}
