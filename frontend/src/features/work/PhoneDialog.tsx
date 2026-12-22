import { useEffect, useMemo, useRef, useState } from "react";
import { Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { encode } from "uqr";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { act } from "./actions";
import { api, type AtLoginState, type PhoneAccess } from "./api";
import { usePoll } from "./data";
import { CopyIcon } from "./Markdown";
import { ago, IconButton } from "./ui";

const WHERE = { tailscale: "Tailscale", name: "This Wi-Fi", network: "This Wi-Fi, by number" };

/** Pair a phone with this computer, and see which ones are. */
export default function PhoneDialog({ onClose }: { onClose: () => void }) {
  const [access, setAccess] = useState<PhoneAccess>();
  const [code, setCode] = useState<{ code: string; until: number }>();
  const [chosen, setChosen] = useState<string>();
  const [busy, setBusy] = useState(false);

  const known = useRef<Set<string>>(undefined);
  const read = (next: PhoneAccess) => {
    setAccess(next);
    const came = known.current && next.devices.filter((device) => !known.current!.has(device.id));
    known.current = new Set(next.devices.map((device) => device.id));
    if (!came?.length) return;
    toast.success(`${came[0].name} is paired`);
    setCode(undefined);
  };
  usePoll(useMemo(() => () => { api.phone().then(read, () => {}); }, []), 2000);
  useEffect(() => {
    if (!access?.on) return;
    if (code && code.until > Date.now() / 1000) {
      const timer = setTimeout(() => setCode(undefined), code.until * 1000 - Date.now());
      return () => clearTimeout(timer);
    }
    void act(api.phoneCode()).then(setCode);
  }, [access?.on, code]);

  const turn = async (on: boolean) => {
    setBusy(true);
    const next = await act(api.setPhone(on));
    if (next) read(next);
    setCode(undefined);
    setBusy(false);
  };
  const address = access?.addresses.find((a) => a.url === chosen) ?? access?.addresses[0];
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Use Atelier on your phone</DialogTitle>
          <DialogDescription>
            Follow your flows, answer their questions and start new ones. This computer does the work, so it has to be awake.
          </DialogDescription>
        </DialogHeader>
        {!access && <p role="status" className="text-body text-muted-foreground">Looking…</p>}
        {access && !access.on && (
          <>
            <ul className="grid list-disc gap-1.5 pl-5 text-body text-muted-foreground">
              <li>Your phone must be on the same Wi-Fi as this computer, or both on Tailscale.</li>
              <li>A paired phone can do all that you can do here, terminals too.</li>
              <li>On Wi-Fi the connection is not encrypted. Use it only on a network you trust.</li>
            </ul>
            <div><Button type="button" disabled={busy} onClick={() => void turn(true)}>Turn on phone access</Button></div>
          </>
        )}
        {access?.on && !address && <p role="alert" className="text-body text-destructive">This computer is on no network. Connect it, and the code shows here.</p>}
        {access?.on && address && (
          <div className="grid gap-5 sm:grid-cols-[auto_1fr]">
            <Qr text={code ? `${address.url}/pair#${code.code}` : ""} />
            <div className="min-w-0">
              <p className="text-sm">Point your phone's camera at the code.</p>
              <p className="mt-3 text-body text-muted-foreground">Or open this address on the phone and type the code:</p>
              <p className="mt-1 flex items-center gap-1 font-mono text-body">
                <span className="min-w-0 break-all">{address.url}</span><CopyIcon text={address.url} label="Copy the address" />
              </p>
              <p className="font-mono text-head tracking-[0.12em]" aria-label="Code">{code ? `${code.code.slice(0, 4)} ${code.code.slice(4)}` : "…"}</p>
              {access.addresses.length > 1 && (
                <fieldset className="mt-3">
                  <legend className="mb-1 text-label text-muted-foreground">Does it not open? Try another address.</legend>
                  {access.addresses.map((one) => (
                    <label key={one.url} className="flex min-h-7 items-baseline gap-2 text-body">
                      <input type="radio" name="address" checked={one.url === address.url} onChange={() => setChosen(one.url)} className="accent-primary" />
                      <span className="shrink-0">{WHERE[one.where]}</span>
                      <span className="min-w-0 truncate font-mono text-label text-muted-foreground">{one.url.replace(/^https?:\/\//, "")}</span>
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
          </div>
        )}
        {access && access.devices.length > 0 && (
          <section aria-label="Paired devices">
            <h3 className="mb-1 font-sans text-label text-muted-foreground">Paired devices</h3>
            <ul>
              {access.devices.map((device) => (
                <li key={device.id} className="flex min-h-9 items-center gap-2 text-body">
                  <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{device.name}</span>
                  <span className="shrink-0 text-label text-muted-foreground">
                    {device.connected ? <span className="text-ok">Connected</span> : `Seen ${ago(device.seen) === "now" ? "just now" : `${ago(device.seen)} ago`}`}
                  </span>
                  <IconButton label={`Unpair ${device.name}`}
                    onClick={() => void act(api.forgetDevice(device.id).then(api.phone)).then((next) => next && read(next))}><Trash2 /></IconButton>
                </li>
              ))}
            </ul>
          </section>
        )}
        {access?.on && (
          <div className="flex flex-wrap items-end gap-3 border-t border-border pt-4">
            <p className="min-w-0 flex-1 basis-64 text-label text-muted-foreground">
              {!access.tailscale
                ? "To use it away from home, and encrypted, install Tailscale on this computer and on the phone. Its address then shows here."
                : access.addresses.some((one) => one.secure)
                  ? "The https address also lets the phone show notifications."
                  : <>For notifications on the phone, run <code className="font-mono">tailscale serve --bg {access.port}</code> on this computer. An https address then shows here.</>}
            </p>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void turn(false)}>Turn off</Button>
          </div>
        )}
        <AtLogin />
      </DialogContent>
    </Dialog>
  );
}

/** Keep Atelier running with no terminal open. */
function AtLogin() {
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
    <label className="flex items-start gap-2 border-t border-border pt-4 text-body pointer-coarse:min-h-11">
      <input type="checkbox" checked={state.on} disabled={busy} onChange={(e) => void turn(e.target.checked)} className="mt-0.5 accent-primary" />
      <span>Start Atelier when I sign in to this computer
        <span className="block text-label text-muted-foreground">Then your phone finds it, and planned messages are sent, with no terminal open.</span>
      </span>
    </label>
  );
}

function Qr({ text }: { text: string }) {
  const { size, data } = useMemo(() => encode(text || " ", { border: 2 }), [text]);
  const path = data.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return (
    <svg role="img" aria-label="QR code to open Atelier on a phone" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"
      className="size-52 shrink-0 rounded-sm bg-white max-sm:mx-auto">
      {text && <path d={path} fill="#000" />}
    </svg>
  );
}
