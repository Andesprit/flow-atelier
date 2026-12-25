import { workspaceKey } from "@/config/workspace";
import type { Session, Space } from "./types";

interface Last {
  sessions: Session[];
  spaces: Space[] | null;
}

// Goes with the rest of `atelier.work.` when this browser may no longer see it.
const KEY = workspaceKey("atelier.work.last");

/** The flows and folders this browser showed last, on screen while the server is asked again. */
export const last: Last = (() => {
  try {
    const { sessions, spaces } = JSON.parse(localStorage.getItem(KEY) ?? "") as Last;
    if (Array.isArray(sessions) && Array.isArray(spaces)) return { sessions, spaces };
  } catch { /* Nothing kept, or it cannot be read. */ }
  return { sessions: [], spaces: null };
})();

export function keep(now: Last) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ sessions: now.sessions, spaces: now.spaces }));
  } catch { /* Storage may be full or disabled. */ }
}
