import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Ask for one more value: a name, and what it is. */
export function NewInput({ start = false, label = "Add an input", first = "Name", second = "What it is", taken, onAdd, onDone }: {
  /** It is open from the beginning. */
  start?: boolean;
  label?: string; first?: string; second?: string;
  taken: object;
  onAdd: (name: string, about: string) => void;
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(start);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const again = name.trim() in taken;
  const add = () => {
    if (!name.trim() || again) return;
    onAdd(name.trim(), about.trim());
    setName("");
    setAbout("");
    setOpen(false);
    onDone?.();
  };
  if (!open) {
    return <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} className="-ml-2 px-2 text-primary"><Plus className="size-3.5" aria-hidden />{label}</Button>;
  }
  const keys = (event: React.KeyboardEvent) => {
    if (event.key === "Enter") { event.preventDefault(); add(); }
    if (event.key === "Escape") { event.stopPropagation(); setOpen(false); onDone?.(); }
  };
  return (
    <div className="grid gap-2 rounded-md bg-field p-3">
      <Input autoFocus aria-label={first} placeholder={first} value={name} aria-invalid={again} onChange={(e) => setName(e.target.value)} onKeyDown={keys} />
      <Input aria-label={second} placeholder={second} value={about} onChange={(e) => setAbout(e.target.value)} onKeyDown={keys} />
      {again && <p role="status" className="text-label text-destructive">There is one with this name.</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!name.trim() || again} onClick={add}>Add</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); onDone?.(); }}>Cancel</Button>
      </div>
    </div>
  );
}
