import { useConduits } from "@/services/ConduitProvider";
import { ConduitRow } from "./conduit-row";

/** The workflows of this folder and of this computer, with the ones that cannot run after them. */
export function ConduitPicker({ selected, onSelect }: { selected: string; onSelect: (name: string) => void }) {
  const { conduits, broken } = useConduits();
  return (
    <div data-testid="conduit-picker" className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
      {conduits.map((c) => <ConduitRow key={c.name} conduit={c} active={c.name === selected} onClick={() => onSelect(c.name)} />)}
      {broken.length > 0 && (
        <ul data-testid="broken-conduits" aria-label="Workflows that cannot run" className="mt-3 grid gap-3 border-t border-border px-2 pt-3">
          {broken.map((c) => (
            <li key={c.name}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words text-item font-semibold leading-tight text-muted-foreground">{c.name}</span>
                <span className="shrink-0 text-label text-destructive">Cannot run</span>
              </div>
              <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-mini leading-relaxed text-muted-foreground">{c.error}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
