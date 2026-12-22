import { useState, type FormEvent } from "react";
import { create } from "zustand";
import { AlarmClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { snooze, wake } from "./actions";
import { boxed, dayAt, sayWhen, soon } from "./Later";
import type { Session } from "./types";

/** So far away that only the person, or a question, brings the flow back. */
const NEVER = Date.UTC(2100, 0, 1) / 1000;

export const sayUntil = (until: number) => (until >= NEVER ? "until you bring it back" : `until ${sayWhen(until)}`);

const useAsked = create<{ session: Session | null }>(() => ({ session: null }));
export const askSnooze = (session: Session) => useAsked.setState({ session });

/** Asks when a flow should come back. One serves the whole page. */
export function SnoozeDialog() {
  const session = useAsked((s) => s.session);
  const close = () => useAsked.setState({ session: null });
  return (
    <Dialog open={!!session} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-md">{session && <Until session={session} onClose={close} />}</DialogContent>
    </Dialog>
  );
}

function Until({ session, onClose }: { session: Session; onClose: () => void }) {
  const [at, setAt] = useState(boxed(dayAt(1, 9)));
  const toMonday = (8 - new Date().getDay()) % 7 || 7;
  const times = [
    ...soon(),
    ...(toMonday > 1 ? [{ label: "On Monday", at: dayAt(toMonday, 9).getTime() / 1000 }] : []),
    { label: "Until I bring it back", at: NEVER },
  ];
  const choose = (until: number) => { onClose(); void snooze(session, until, sayUntil(until)); };
  const submit = (event: FormEvent) => { event.preventDefault(); choose(new Date(at).getTime() / 1000); };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Snooze</DialogTitle>
        <DialogDescription>“{session.title}” leaves the list until then. It comes back sooner when it needs you.</DialogDescription>
      </DialogHeader>
      <div className="-mx-2 grid min-w-0">
        {times.map(({ label, at: until }) => (
          <button key={label} type="button" onClick={() => choose(until)}
            className="flex min-h-9 items-center gap-2.5 rounded-sm px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-11">
            <AlarmClock className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex-1">{label}</span>
            {until < NEVER && <span className="text-label text-muted-foreground">{sayWhen(until)}</span>}
          </button>
        ))}
      </div>
      <form onSubmit={submit} className="flex min-w-0 flex-wrap items-end gap-2 border-t border-border pt-4">
        <label className="grid min-w-0 flex-1 basis-60 gap-1.5 text-body">Or until
          <Input type="datetime-local" value={at} min={boxed(new Date())} required onChange={(e) => setAt(e.target.value)} />
        </label>
        <Button type="submit" variant="outline">Snooze</Button>
      </form>
    </>
  );
}

/** Above a flow that is snoozed: until when, and the way to end it. */
export function Snoozed({ session }: { session: Session }) {
  if (!session.snoozed) return null;
  return (
    <p className="flex min-h-9 shrink-0 items-center gap-2 border-b border-border pl-4 pr-2 text-label text-muted-foreground pointer-coarse:min-h-11">
      <AlarmClock className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">Snoozed {sayUntil(session.snoozed)}</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => void wake(session)}>Bring it back</Button>
    </p>
  );
}
