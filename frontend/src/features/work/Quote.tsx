import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Split, TextQuote } from "lucide-react";
import { addTo, setDraft, sideFlow, workflowOf } from "./actions";
import { useWork } from "./store";

export const quoted = (text: string) => `${text.trim().replace(/^/gm, "> ")}\n\n`;

/** What to do with words selected in a flow: answer them, or ask about them on the side. */
export function Quote({ area, session }: { area: RefObject<HTMLElement | null>; session: string }) {
  const [found, setFound] = useState<{ text: string; top: number; left: number } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!selection?.rangeCount || !text) return setFound(null);
      const range = selection.getRangeAt(0);
      if (!area.current?.contains(range.commonAncestorContainer)) return setFound(null);
      const end = [...range.getClientRects()].pop() ?? range.getBoundingClientRect();
      setFound({ text, top: Math.min(end.bottom + 8, window.innerHeight - 60), left: Math.min(Math.max(8, end.right - 80), window.innerWidth - 230) });
    };
    // Not while the selection still grows.
    const later = () => { clearTimeout(timer); timer = setTimeout(look, 250); };
    const hide = () => setFound(null);
    document.addEventListener("selectionchange", later);
    window.addEventListener("scroll", hide, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", later);
      window.removeEventListener("scroll", hide, true);
    };
  }, [area]);
  const flow = useWork((s) => s.sessions.find((x) => x.id === session));
  if (!found || !flow) return null;
  const done = () => { window.getSelection()?.removeAllRanges(); setFound(null); };
  const button = "inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-body hover:bg-muted pointer-coarse:h-11 [&_svg]:size-3.5";
  return createPortal(
    <div role="toolbar" aria-label="Selected text" style={{ top: found.top, left: found.left }}
      // A press must not take the selection away before the click comes.
      onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}
      className="fixed z-dropdown flex rounded-md border border-border-strong bg-card p-0.5 shadow-xl">
      <button type="button" className={button} onClick={() => { addTo(flow, quoted(found.text)); done(); }}><TextQuote /> Answer this</button>
      {!workflowOf(flow.harness) && !flow.archived && (
        <button type="button" className={button} onClick={() => {
          done();
          void sideFlow(flow.space, flow.id).then((side) => { if (side) setDraft(side.id, { text: quoted(found.text) }); });
        }}><Split /> Ask on the side</button>
      )}
    </div>,
    document.body,
  );
}
