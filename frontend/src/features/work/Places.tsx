import { create } from "zustand";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, openFile } from "./actions";
import { api } from "./api";
import { Hit } from "./FilesPanel";
import { fileName, folderOf, isMac } from "./ui";

interface Found { space: string; word: string; defines: boolean; hits: { path: string; line: number; text: string }[] }
const useFound = create<{ found: Found | null }>(() => ({ found: null }));

/** Go to where a name is defined. When that is here, or nowhere, show where it is used. */
export async function follow(space: string, word: string, path: string, line: number) {
  const found = await act(api.word(space, word, path, line));
  if (!found) return;
  if (!found.hits.length) return void toast(`“${word}” is nowhere else in this folder`);
  if (found.defines && found.hits.length === 1) return openFile(space, found.hits[0].path, found.hits[0].line);
  useFound.setState({ found: { space, word, ...found } });
}

/** The name that a click in some code means, if it asks to follow it. */
export function nameAt(event: { clientX: number; clientY: number; metaKey: boolean; ctrlKey: boolean }): string | undefined {
  if (!(isMac ? event.metaKey : event.ctrlKey)) return;
  const spot = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  // Safari knows it by its older name only.
  const range = spot ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const text = (spot?.offsetNode ?? range?.startContainer)?.textContent ?? "";
  const at = spot?.offset ?? range?.startOffset ?? 0;
  return /[\w$]*$/.exec(text.slice(0, at))![0] + /^[\w$]*/.exec(text.slice(at))![0] || undefined;
}

/** The places of a name, to choose from. One serves the whole page. */
export function PlacesDialog() {
  const found = useFound((s) => s.found);
  const close = () => useFound.setState({ found: null });
  return (
    <Dialog open={!!found} onOpenChange={(next) => !next && close()}>
      {found && (
        <DialogContent className="flex max-h-[85dvh] max-w-2xl flex-col">
          <DialogHeader>
            <DialogTitle>{found.defines ? "Where it is defined" : "Where it is used"}</DialogTitle>
            <DialogDescription><span className="font-mono">{found.word}</span>, in {found.hits.length} places</DialogDescription>
          </DialogHeader>
          <ul className="-mx-2 min-h-0 overflow-y-auto" onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (!step) return;
            e.preventDefault();
            const all = [...e.currentTarget.querySelectorAll("button")];
            all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length].focus();
          }}>
            {found.hits.map((hit) => (
              <li key={`${hit.path} ${hit.line}`}>
                <button type="button" title={hit.path} onClick={() => { close(); openFile(found.space, hit.path, hit.line); }}
                  className="grid w-full gap-0.5 rounded-sm px-2 py-1.5 text-left hover:bg-muted focus-visible:bg-muted pointer-coarse:py-2.5">
                  <span className="flex min-w-0 items-baseline gap-2 text-body">
                    <span className="shrink-0">{fileName(hit.path)}<span className="text-muted-foreground">:{hit.line}</span></span>
                    <span className="truncate text-label text-muted-foreground">{folderOf(hit.path)}</span>
                  </span>
                  <span className="flex min-w-0 font-mono text-label"><Hit text={hit.text} query={found.word} /></span>
                </button>
              </li>
            ))}
          </ul>
        </DialogContent>
      )}
    </Dialog>
  );
}
