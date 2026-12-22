import { useEffect, useMemo, useRef } from "react";
import { notificationsOn } from "@/hooks/useRunNotifications";
import { showSession } from "./actions";
import { useLayout } from "./layout";
import { computerUrl } from "./api";
import { useWork } from "./store";
import type { Session, SessionState } from "./types";
import { isTouch } from "./ui";

const SAY: Partial<Record<SessionState, string>> = {
  blocked: "needs you", done: "is done", failed: "failed",
};

/** The flows that are out of the list for now: those snoozed, with their subflows. */
export function snoozedOnes(sessions: Session[]): Set<string> {
  const found = new Set(sessions.filter((s) => s.snoozed).map((s) => s.id));
  if (!found.size) return found;
  for (let size = 0; size < found.size;) {
    size = found.size;
    for (const s of sessions) if (s.parent && found.has(s.parent)) found.add(s.id);
  }
  return found;
}

/** Go to the next chat or terminal that waits for the person, the most urgent first. */
export function nextWaiting() {
  const { sessions } = useWork.getState();
  const snoozed = snoozedOnes(sessions);
  const current = useLayout.getState().space;
  for (const state of ["blocked", "failed", "done"] as const) {
    const waiting = sessions.filter((s) => s.state === state && !s.archived && !snoozed.has(s.id));
    const next = waiting.find((s) => s.space === current) ?? waiting[0];
    if (next) return showSession(next);
  }
}

/** Count what waits in the page title, and notify while the page is out of sight. */
export function useAttention() {
  const here = useWork((s) => s.sessions);
  const computers = useWork((s) => s.computers);
  const sessions = useMemo(() => [...here, ...computers.flatMap((c) => c.flows)], [here, computers]);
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
    const snoozed = snoozedOnes(sessions);
    for (const session of sessions) {
      if (snoozed.has(session.id)) continue;
      const said = SAY[session.state];
      const old = known.get(session.id);
      if (!said || !old || old === session.state) continue;
      // It goes on when its subflows end.
      if (session.state === "done" && sessions.some((s) => s.parent === session.id && (s.state === "working" || s.state === "blocked"))) continue;
      const computer = computers.find((c) => c.flows.includes(session));
      const notice = new Notification(`${session.title} ${said}`, { tag: session.id, body: computer && `On ${computer.name}` });
      notice.onclick = () => {
        window.focus();
        if (computer) window.open(computerUrl(computer.id, session.id), `atelier-${computer.id}`);
        else showSession(session);
        notice.close();
      };
    }
  }, [sessions, computers]);
}
