import { useEffect, useRef } from "react";
import { PHONE } from "./useIsMobile";

/** What lies over the page on a phone, the top one last. Back closes that instead of leaving the page. */
const layers: (() => void)[] = [];
/** Dialogs and menus all close with this key. */
const escape = () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
/** They share one step in the history. */
const marked = () => !!(window.history.state as { layer?: boolean } | null)?.layer;

let timer: ReturnType<typeof setTimeout> | undefined;
/** The step in front is ours; and this page itself is going back from it. */
let stepped = false;
let leaving = false;
function settle() {
  clearTimeout(timer);
  // A menu closes as the dialog it opens comes, and what is opened from a menu adds a step of its own.
  timer = setTimeout(() => {
    if (layers.length && !marked()) {
      window.history.pushState({ ...window.history.state, layer: true }, "");
      stepped = true;
    } else if (!layers.length && marked()) {
      leaving = true;
      window.history.back();
    }
  }, 60);
}

// Before the router, which has nothing to do for these steps: it would bring back what was in front.
window.addEventListener("popstate", (event) => {
  const ours = stepped;
  stepped = false;
  if (marked()) {
    event.stopImmediatePropagation();
    // The step of something that is closed already is no place to stay at.
    if (!layers.length) window.history.back();
    return;
  }
  if (leaving || (layers.length && ours)) event.stopImmediatePropagation();
  leaving = false;
  if (!layers.length) return;
  layers[layers.length - 1]();
  settle();
}, { capture: true });

/** Let Back close this on a phone while it is `shown`. */
export function useLayer(shown = true, close: () => void = escape) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!shown || !window.matchMedia(PHONE).matches) return;
    const layer = () => latest.current();
    layers.push(layer);
    settle();
    return () => { layers.splice(layers.indexOf(layer), 1); settle(); };
  }, [shown]);
}

/** For what is only there while it is open. */
export function Layer() {
  useLayer();
  return null;
}
