import { Button } from "@/components/ui/button";
import { usePush } from "@/hooks/usePush";

export function PushToggle() {
  const { supported, on, missing, busy, message, toggle } = usePush();
  if (missing) return null;

  return (
    <section className="grid gap-2 border-t border-border pt-4">
      {supported ? (
        <Button variant="outline" className="whitespace-normal" disabled={busy} onClick={() => void toggle()}>
          {on ? "Disable completion notifications" : "Enable completion notifications"}
        </Button>
      ) : <p>Completion notifications require a supported secure browser or Home Screen app.</p>}
      {supported && <p className="text-label text-muted-foreground">Receive completions from every project on this machine, including CLI and scheduled runs.</p>}
      {message && <p role="status" className="text-muted-foreground">{message}</p>}
    </section>
  );
}

