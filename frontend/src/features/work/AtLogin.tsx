import { useEffect, useState } from "react";
import { toast } from "sonner";
import { act } from "./actions";
import { api, type AtLoginState } from "./api";

/** Keep Atelier running with no terminal open. */
export function AtLogin() {
  const [state, setState] = useState<AtLoginState>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.atLogin().then(setState, () => {}); }, []);
  if (!state?.supported) return null;
  const turn = async (on: boolean) => {
    setBusy(true);
    const next = await act(api.setAtLogin(on));
    setBusy(false);
    if (!next) return;
    setState(next);
    if (next.on) toast.success("Atelier starts by itself now", { description: "You can close the terminal it runs in. It goes on at the same address." });
  };
  return (
    <label className="flex items-start gap-2 text-body pointer-coarse:min-h-11">
      <input type="checkbox" checked={state.on} disabled={busy} onChange={(e) => void turn(e.target.checked)} className="mt-0.5 accent-primary" />
      <span>Start Atelier when I sign in to this computer
        <span className="block text-label text-muted-foreground">Then your phone finds it, and planned messages are sent, with no terminal open.</span>
      </span>
    </label>
  );
}
