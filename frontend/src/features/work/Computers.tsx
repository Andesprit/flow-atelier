import { useState, type FormEvent } from "react";
import { create } from "zustand";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act } from "./actions";
import { api } from "./api";

const useAsked = create<{ open: boolean }>(() => ({ open: false }));
export const askConnect = () => useAsked.setState({ open: true });

/** Pairs this computer with another one that runs Atelier. One serves the whole page. */
export function ConnectDialog() {
  const open = useAsked((s) => s.open);
  const close = () => useAsked.setState({ open: false });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-md">{open && <Connect onClose={close} />}</DialogContent>
    </Dialog>
  );
}

function Connect({ onClose }: { onClose: () => void }) {
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const linked = /#\w/.test(address);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const made = await act(api.addComputer(address, linked ? "" : code));
    setBusy(false);
    if (!made) return;
    toast.success(`${made.name} is connected`, { description: "Its flows are in the list, below your folders." });
    onClose();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Connect another computer</DialogTitle>
        <DialogDescription>See its flows here, and open them with a click. The work stays on that computer.</DialogDescription>
      </DialogHeader>
      <ol className="grid list-decimal gap-1.5 pl-5 text-body text-muted-foreground">
        <li>On the other computer, open Atelier and choose <span className="text-foreground">Use on your phone</span>.</li>
        <li>Turn phone access on there, and copy the link.</li>
        <li>Paste it here. You can also type the address and the code.</li>
      </ol>
      <form onSubmit={(event) => void submit(event)} className="grid gap-3">
        <label className="grid gap-1.5 text-body">Link or address
          <Input value={address} required autoFocus spellCheck={false} autoCapitalize="off" autoCorrect="off"
            placeholder="http://mac-mini.local:8470" onChange={(e) => setAddress(e.target.value)} />
        </label>
        {!linked && (
          <label className="grid gap-1.5 text-body">Code
            <Input value={code} required maxLength={12} spellCheck={false} autoComplete="off" className="font-mono uppercase"
              onChange={(e) => setCode(e.target.value)} />
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Connecting…" : "Connect"}</Button>
        </div>
      </form>
    </>
  );
}
