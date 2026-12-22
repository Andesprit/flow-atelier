import { create } from "zustand";

/** The text of a file as the disk had it. */
export interface Saved { text: string; digest: string | null; crlf: boolean }
interface Unsaved { text: string; saved: Saved }

export const keyOf = (space: string, path: string) => `${space}\n${path}`;

const PLACE = "atelier.work.unsaved ";
const read = (): Record<string, Unsaved> => {
  try {
    return Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
      .filter((name) => name.startsWith(PLACE))
      .map((name) => [name.slice(PLACE.length), JSON.parse(localStorage.getItem(name)!) as Unsaved]));
  } catch {
    return {};
  }
};

/** Files with text that is not saved yet. A phone may drop the page at any time, so the browser keeps them. */
export const useUnsaved = create<Record<string, Unsaved>>(read);

const later = new Map<string, ReturnType<typeof setTimeout>>();
/** Those that the browser has no room for. */
const only = new Set<string>();
window.addEventListener("beforeunload", (event) => { if (only.size || later.size) event.preventDefault(); });

function keep(key: string) {
  clearTimeout(later.get(key));
  later.delete(key);
  const one = useUnsaved.getState()[key];
  only.delete(key);
  try {
    if (one) localStorage.setItem(PLACE + key, JSON.stringify(one));
    else localStorage.removeItem(PLACE + key);
  } catch {
    if (one) only.add(key);
  }
}
document.addEventListener("visibilitychange", () => { if (document.hidden) [...later.keys()].forEach(keep); });

/** Remember a file's text, or forget it when it is saved. */
export function setUnsaved(key: string, one: Unsaved | null) {
  // Another tab of the browser may have such text in this file.
  if (!one && !(key in useUnsaved.getState())) return;
  useUnsaved.setState(({ [key]: _, ...rest }) => (one ? { ...rest, [key]: one } : rest), true);
  clearTimeout(later.get(key));
  if (one) later.set(key, setTimeout(() => keep(key), 400));
  else keep(key);
}
