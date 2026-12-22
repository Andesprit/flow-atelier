import { useEffect, useRef } from "react";
import { notificationsOn } from "@/hooks/useRunNotifications";
import { showSession } from "./actions";
import { useLayout } from "./layout";
import { useWork } from "./store";
import type { SessionState } from "./types";
import { isTouch } from "./ui";

const SAY: Partial<Record<SessionState, string>> = {
  blocked: "needs you", done: "is done", failed: "failed",
};

/** Go to the next chat or terminal that waits for the person, the most urgent first. */
export function nextWaiting() {
  const { sessions } = useWork.getState();
  const current = useLayout.getState().space;
  for (const state of ["blocked", "failed", "done"] as const) {
    const waiting = sessions.filter((s) => s.state === state && !s.archived);
    const next = waiting.find((s) => s.space === current) ?? waiting[0];
    if (next) return showSession(next);
  }
}

/** Count what waits in the page title, and notify while the page is out of sight. */
export function useAttention() {
  const sessions = useWork((s) => s.sessions);
  const before = useRef<Map<string, SessionState>>(undefined);
  const waiting = sessions.filter((s) => s.state === "blocked").length;
  const working = sessions.filter((s) => s.state === "working").length;

  useEffect(() => {
    const was = document.title;
    document.title = waiting ? `? ${waiting} waiting · atelier` : working ? `● ${working} working · atelier` : "atelier";
    return () => { document.title = was; };
  }, [waiting, working]);

  useEffect(() => {
    const known = before.current;
    before.current = new Map(sessions.map((s) => [s.id, s.state]));
    // On a phone the page is not alive in the background: the server sends the notice instead.
    if (!known || !document.hidden || !notificationsOn() || isTouch()) return;
    for (const session of sessions) {
      const said = SAY[session.state];
      const old = known.get(session.id);
      if (!said || !old || old === session.state) continue;
      // It goes on when its subflows end.
      if (session.state === "done" && sessions.some((s) => s.parent === session.id && (s.state === "working" || s.state === "blocked"))) continue;
      const notice = new Notification(`${session.title} ${said}`, { tag: session.id });
      notice.onclick = () => { window.focus(); showSession(session); notice.close(); };
    }
  }, [sessions]);
}
