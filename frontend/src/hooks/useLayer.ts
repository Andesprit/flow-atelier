import { useEffect, useRef } from "react";
import { PHONE } from "./useIsMobile";

/** What lies over the page on a phone, the top one last. Back closes that instead of leaving the page. */
const layers: (() => void)[] = [];
/** Dialogs and menus all close with this key. */
const escape = () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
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
    // What was opened over something that is still open is gone now. The router has to know.
    if (layers.length) return void (stepped = true);
    event.stopImmediatePropagation();
    // The step of something that is closed already is no place to stay at.
    window.history.back();
    return;
  }
  if (leaving || (layers.length && ours)) event.stopImmediatePropagation();
  if (leaving) {
    leaving = false;
    settle();  // Something else may have opened meanwhile.
    return;
  }
  if (!layers.length) return;
  layers[layers.length - 1]();
  settle();
}, { capture: true });
// A page that was dropped with a menu open still has its step.
settle();

/** Change the history once a menu that closes has taken its step away. */
export function afterLayers(change: () => void) {
  if (marked() || leaving) setTimeout(() => afterLayers(change), 20);
  else change();
}

/** The Back of the page itself: it closes what is still open, or does `leave`. */
export function goBack(leave: () => void) {
  if (layers.length) window.history.back();
  else afterLayers(leave);
}

/** Let Back close this on a phone or a tablet while it is `shown`. */
export function useLayer(shown = true, close: () => void = escape) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!shown || !window.matchMedia(`${PHONE}, (pointer: coarse)`).matches) return;
    const layer = () => latest.current();
    layers.push(layer);
    settle();
    return () => { layers.splice(layers.indexOf(layer), 1); settle(); };
  }, [shown]);
}

/** What had the focus below the dialogs and menus. */
let below: HTMLElement | null = null;
window.addEventListener("focusin", ({ target }) => {
  if (target instanceof HTMLElement && !target.closest("[role=dialog]")) below = target;
});

/** For what is only there while it is open. */
export function Layer() {
  useLayer();
  // A dialog that no button opened gives the focus to nobody. What its command opened may want it, and
  // on a phone it would bring the keyboard.
  useEffect(() => () => void setTimeout(() => {
    if (document.activeElement !== document.body || window.matchMedia("(pointer: coarse)").matches) return;
    if (!below?.closest("[data-pane]:not([data-front])")) below?.focus({ preventScroll: true });
  }), []);
  return null;
}
