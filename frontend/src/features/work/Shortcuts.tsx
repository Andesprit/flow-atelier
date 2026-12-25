import { useEffect, useState } from "react";
import { create } from "zustand";
import { RotateCcw, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { pressed, spelled, TAKEN, useKeys } from "./keys";
import type { Command } from "./Palette";
import { IconButton } from "./ui";

const useShown = create<{ shown: boolean }>(() => ({ shown: false }));
export const showShortcuts = () => useShown.setState({ shown: true });

/** Those that stay where they are. */
const FIXED = [
  ["Find anything", "Mod+K"], ["Open a file", "Mod+P"], ["Go to a tab", "Alt+1 … 9"], ["Go to the pane before or after", "Alt+[ ]"],
  ["Send the message", "Enter"], ["A new line", "Shift+Enter"], ["Send, and go on somewhere else", "Mod+Enter"], ["Put the message aside", "Mod+S"],
  ["Your messages before", "↑ in an empty message"], ["Answer a question", "1 … 9"], ["Save a file", "Mod+S"], ["Go to where a name is defined", "F12"], ["Choose several flows in the list", "Mod+click"], ["Choose all up to a flow", "Shift+click"],
];

export const slot = (command: Command) => command.shortcut ?? command.id;

/** Every shortcut, and a way to choose other keys. */
export function ShortcutsDialog({ commands }: { commands: Command[] }) {
  const shown = useShown((s) => s.shown);
  return shown && <Shortcuts commands={commands} onClose={() => useShown.setState({ shown: false })} />;
}

function Shortcuts({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const own = useKeys((s) => s.own);
  const [query, setQuery] = useState("");
  const [waiting, setWaiting] = useState<Command | null>(null);
  const [said, setSaid] = useState("");
  const now = (command: Command) => own[slot(command)] ?? command.shortcut ?? "";
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());

  useEffect(() => {
    if (!waiting) return;
    const hear = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") return setWaiting(null);
      const next = pressed(event);
      if (!next) return;
      if (TAKEN.has(next)) return setSaid(`${spelled(next)} belongs to the browser or to something that stays. Try others.`);
      const before = commands.find((one) => one !== waiting && now(one) === next);
      useKeys.setState({ own: { ...own, [slot(waiting)]: next, ...(before && { [slot(before)]: "" }) } });
      setSaid(before ? `“${before.name}” has no keys now.` : "");
      setWaiting(null);
    };
    window.addEventListener("keydown", hear, true);
    return () => window.removeEventListener("keydown", hear, true);
  });

  const reset = (command: Command) => {
    const { [slot(command)]: _, ...rest } = own;
    const other = commands.find((one) => one !== command && !!command.shortcut && now(one) === command.shortcut);
    useKeys.setState({ own: other ? { ...rest, [slot(other)]: "" } : rest });
    setSaid(other ? `“${other.name}” has no keys now.` : "");
  };
  const row = "flex min-h-9 items-center gap-2 rounded-sm px-2 text-body hover:bg-muted/60";
  const kbd = "rounded-sm border border-border px-1.5 py-0.5 font-mono text-label";
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[85dvh] max-w-xl flex-col">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Click the keys of a command to choose others. They hold on this device.</DialogDescription>
        </DialogHeader>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter" aria-label="Filter the commands" />
        <p role="status" className={cn("text-label", said ? "text-warning" : "sr-only")}>{said}</p>
        <div className="-mx-2 min-h-0 overflow-y-auto">
          <ul>
            {commands.filter((command) => matches(command.name)).map((command) => {
              const has = now(command);
              const waits = waiting === command;
              return (
                <li key={command.id} className={row}>
                  <span className="min-w-0 flex-1 truncate">{command.name}</span>
                  {slot(command) in own && <IconButton label={`Usual keys for ${command.name}`} className="size-6" onClick={() => reset(command)}><RotateCcw /></IconButton>}
                  {has && !waits && <IconButton label={`No keys for ${command.name}`} className="size-6" onClick={() => useKeys.setState({ own: { ...own, [slot(command)]: "" } })}><X /></IconButton>}
                  <button type="button" aria-label={`Keys for ${command.name}: ${has ? spelled(has) : "none"}`} onClick={() => { setSaid(""); setWaiting(waits ? null : command); }}
                    className={cn(kbd, "min-h-7 min-w-14 hover:border-border-strong", waits && "border-primary text-primary", !has && !waits && "text-muted-foreground")}>
                    {waits ? "Press the keys…" : has ? spelled(has) : "Add"}
                  </button>
                </li>
              );
            })}
          </ul>
          <h3 className="px-2 pb-1 pt-4 font-sans text-label font-normal text-muted-foreground">These stay as they are</h3>
          <ul>
            {FIXED.filter(([name]) => matches(name)).map(([name, fixed]) => (
              <li key={name} className={row}><span className="min-w-0 flex-1 truncate">{name}</span><kbd className={kbd}>{spelled(fixed)}</kbd></li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
