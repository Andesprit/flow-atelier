import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import { markSeen, useWork } from "./store";

/** Lets go of the end, before something moves the reader away from it. */
export const Hold = createContext<() => void>(() => {});

/** The part of a list that scrolls around an element. */
export function scrollerOf(element: HTMLElement): HTMLElement {
  let area = element.parentElement;
  while (area && !/auto|scroll/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
  return area ?? document.documentElement;
}

/** A conversation that keeps its end in view while the reader is there, and only then. */
export function Follow({ children, header, footer, reset }: {
  children: ReactNode;
  /** Stays above. */
  header?: ReactNode;
  /** Stays below, such as the message box. */
  footer?: ReactNode;
  /** Goes to the end again when this changes. */
  reset?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const before = useRef(0);
  const [away, setAway] = useState(false);
  const toEnd = () => {
    const area = scroller.current;
    if (area) area.scrollTop = area.scrollHeight;
  };
  const measure = (area: HTMLElement) => setAway(area.scrollHeight - area.scrollTop - area.clientHeight > 400);
  useLayoutEffect(() => {
    const follow = new ResizeObserver(() => { if (stick.current) toEnd(); else measure(scroller.current!); });
    follow.observe(content.current!);
    follow.observe(scroller.current!);
    return () => follow.disconnect();
  }, []);
  const letGo = useCallback(() => { stick.current = false; }, []);
  useLayoutEffect(() => { stick.current = true; setAway(false); toEnd(); }, [reset]);
  return (
    <div className="flow-talk flex h-full flex-col">
      {header}
      <div
        ref={scroller}
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          // Away from the end because the reader went up, not because a picture came in below.
          if (scrollHeight - scrollTop - clientHeight < 40) stick.current = true;
          else if (scrollTop < before.current - 1) stick.current = false;
          before.current = scrollTop;
          measure(e.currentTarget);
        }}
        className="flow-land min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div ref={content} className="flow-room flex min-h-full w-full max-w-[53.5rem] flex-col pr-6 pt-6 phone:pr-3.5 phone:pt-4"
          // What someone opens stays where they clicked, and grows down.
          onClickCapture={(e) => { if ((e.target as Element).closest("[aria-expanded=false]:not([aria-haspopup]), [data-unfold]")) letGo(); }}><Hold.Provider value={letGo}>{children}</Hold.Provider></div>
      </div>
      <div className="flow-land flow-foot relative flex min-h-0 w-full max-w-[53.5rem] flex-col pb-4 pr-6 phone:pb-[calc(0.5rem+var(--safe-bottom))] phone:pr-2">
        {away && (
          <button type="button" onClick={() => { stick.current = true; toEnd(); }}
            className="absolute -top-10 left-1/2 z-[3] inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-label shadow-lg hover:bg-muted">
            <ArrowDown className="size-3.5" /> Latest
          </button>
        )}
        {footer}
      </div>
    </div>
  );
}

/** Say that a result was looked at, once the page really shows it. */
export function useSeen(id: string, visible: boolean) {
  const state = useWork((s) => s.sessions.find((x) => x.id === id)?.state);
  const link = useWork((s) => s.link);  // It is not heard while the connection is away.
  const unread = visible && (state === "done" || state === "failed");
  useEffect(() => {
    if (!unread) return;
    const seen = () => { if (!document.hidden) markSeen(id); };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [id, unread, link]);
}
