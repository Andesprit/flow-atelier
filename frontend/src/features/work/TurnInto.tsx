import { useState } from "react";
import { create } from "zustand";
import { Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { act, showSession, workflowOf } from "./actions";
import { api } from "./api";
import { plural } from "./Steps";
import { useWork } from "./store";
import { useSubflows } from "./Subflows";
import type { Session } from "./types";
import { isTouch } from "./ui";

const useTurning = create<{ flow: Session | null }>(() => ({ flow: null }));
/** Ask what differs each time, and then for a workflow of a whole flow. */
export const turnInto = (flow: Session) => useTurning.setState({ flow });

/** Whether an agent can make a workflow of it: something was said, and an agent answers there. */
export const canTurnInto = (flow: Session | undefined): flow is Session =>
  flow?.kind === "agent" && !flow.archived && !workflowOf(flow.harness) && flow.title !== "New flow";

/** Stands where a flow ended, as long as an agent answers in it. */
export function TurnIntoButton({ id }: { id: string }) {
  const flow = useWork((s) => s.sessions.find((one) => one.id === id));
  if (!canTurnInto(flow)) return null;
  return (
    <Button type="button" size="sm" variant="outline" title="To run it again, with other inputs or in another folder" className="sm:ml-auto" onClick={() => turnInto(flow)}>
      <Workflow className="size-3.5" /> Turn into a workflow
    </Button>
  );
}

/** One serves the whole page. */
export function TurnIntoDialog() {
  const flow = useTurning((s) => s.flow);
  return (
    <Dialog open={!!flow} onOpenChange={(next) => !next && useTurning.setState({ flow: null })}>
      {flow && <Asking key={flow.id} flow={flow} />}
    </Dialog>
  );
}

function Asking({ flow }: { flow: Session }) {
  const [differs, setDiffers] = useState("");
  const [busy, setBusy] = useState(false);
  const helpers = useSubflows(flow.id).length;
  const close = () => useTurning.setState({ flow: null });
  const go = async () => {
    setBusy(true);
    const asked = await act(api.turnInto(flow.id, differs.trim()).then(() => true));
    setBusy(false);
    if (!asked) return;
    close();
    showSession(flow);
  };
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Turn this flow into a workflow</DialogTitle>
        <DialogDescription>
          {flow.harness} reads everything that was done here{helpers > 0 && `, also in ${helpers === 1 ? "its subflow" : `its ${plural(helpers, "subflow")}`}`}. It keeps the steps that worked, so you can run them again.
        </DialogDescription>
      </DialogHeader>
      <label className="block text-body">
        What will be different each time?
        <textarea rows={3} autoFocus={!isTouch()} value={differs} onChange={(e) => setDiffers(e.target.value)} placeholder="For example: the topic of the video, the folder with the pictures"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !isTouch() && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } }}
          className="mt-1.5 block w-full resize-none rounded-md border-[1.5px] border-border bg-field px-3.5 py-2.5 text-sm outline-none focus:border-flow" />
        <span className="mt-1.5 block text-label text-muted-foreground">You can leave this empty. The agent also looks for it.</span>
      </label>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
        <Button type="button" disabled={busy} onClick={() => void go()}>Make the workflow</Button>
      </DialogFooter>
    </DialogContent>
  );
}
