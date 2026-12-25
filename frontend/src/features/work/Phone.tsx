import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AppWindow, ArrowLeft, Bell, BellOff, CheckCheck, ChevronDown, EllipsisVertical, Files, FolderPlus, GitCompare, History, Kanban, List,
  MessageSquarePlus, Moon, Palette, PencilRuler, Search, Settings, SquareTerminal, Sun, X,
} from "lucide-react";
import { toast } from "sonner";
import { Logo } from "@/components/Logo";
import { useTheme } from "@/context/ThemeContext";
import { afterLayers, goBack } from "@/hooks/useLayer";
import { usePush } from "@/hooks/usePush";
import { showThemes } from "@/theme/ThemesButton";
import { addDraft, open, openChat, openTerminal, showSession, useOpened } from "./actions";
import { snoozedOnes } from "./attention";
import { placeOf, useData } from "./data";
import { showSettings } from "./dialogs";
import { findIn } from "./Find";
import { focusedPane, focusPane, panes, useLayout, type Desk, type SidePanel } from "./layout";
import { shut, viewName } from "./Panes";
import { useSessionItems } from "./SessionMenu";
import { markSeen, RUN, useWork } from "./store";
import type { Session, SessionState, Space } from "./types";
import { ago, IconButton, Menu, StateIcon, type MenuItem } from "./ui";

/** A phone shows the list of flows or one open thing. Each thing opened is a step in the browser's history. */
export const LIST = "/work";
export const OPEN = "/work/open";

/** Move between the list and what is open. Says whether the list is on show. */
export function usePhoneRoute(phone: boolean): boolean {
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const times = useOpened((s) => s.times);
  const listed = phone && pathname !== OPEN;

  useEffect(() => useOpened.subscribe(() => {
    if (!phone) return;
    const { space, desks } = useLayout.getState();
    const tab = space && desks[space]?.tabs.find((t) => t.id === desks[space].active);
    // What is in front already, or came in its place, is no further step.
    const now = state as { space?: string; tab?: string; pane?: string; drawer?: string } | null;
    if (tab && pathname === OPEN && !now?.drawer && now?.space === space && now.tab === tab.id && now.pane === tab.focus) return;
    navigate(OPEN, { state: tab && { space, tab: tab.id, pane: tab.focus } });
  }), [phone, navigate, pathname, state]);

  // Back goes to what was open before, if it still is.
  useEffect(() => {
    if (!phone || pathname !== OPEN || !state) return;
    const { space, tab, pane } = state as { space: string; tab: string; pane: string };
    const layout = useLayout.getState();
    const found = layout.desks[space]?.tabs.find((t) => t.id === tab);
    if (!found || !panes(found.root).some((p) => p.id === pane)) return;
    if (layout.space === space && layout.desks[space].active === tab && found.focus === pane) return;
    layout.setSpace(space);
    layout.edit(space, (desk) => focusPane(desk, tab, pane));
  }, [phone, pathname, state, times]);

  // Another tab or pane came to the front without being opened, so this step is that one now.
  const front = useLayout((s) => {
    const tab = s.space ? s.desks[s.space]?.tabs.find((t) => t.id === s.desks[s.space!].active) : undefined;
    return tab && `${s.space}\n${tab.id}\n${tab.focus}`;
  });
  useEffect(() => {
    if (!phone || !front) return;
    let gone = false;
    const note = () => {
      if (gone) return;
      const [space, tab, pane] = front.split("\n");
      const now = (window.history.state as { usr?: { space?: string; tab?: string; pane?: string; drawer?: string } } | null)?.usr;
      if (window.location.pathname !== OPEN || (now?.space === space && now.tab === tab && now.pane === pane)) return;
      navigate(OPEN, { replace: true, state: { ...now, space, tab, pane } });
    };
    // What was opened adds its own step first.
    const timer = setTimeout(() => afterLayers(note), 80);
    return () => { gone = true; clearTimeout(timer); };
  }, [phone, front, navigate]);

  // A window that becomes this narrow goes on with what it showed.
  const was = useRef(phone);
  useEffect(() => {
    if (phone && !was.current && front && window.location.pathname !== OPEN) {
      const [space, tab, pane] = front.split("\n");
      navigate(OPEN, { state: { space, tab, pane } });
    }
    was.current = phone;
  }, [phone, front, navigate]);

  // Nothing is left to show after the last tab of a folder closes.
  const empty = useLayout((s) => !s.space || !s.desks[s.space]?.active);
  useEffect(() => {
    if (phone && pathname === OPEN && empty) navigate(LIST, { replace: true });
  }, [phone, pathname, empty, navigate]);
  return listed;
}

/** Keep the page as tall as what the phone shows, also while its keyboard is open. */
export function useVisibleHeight(phone: boolean) {
  useEffect(() => {
    const view = window.visualViewport;
    if (!phone || !view) return;
    const { style } = document.documentElement;
    const measure = () => {
      // Pinching makes it smaller too, and must not move the page about.
      if (view.scale > 1.05) return;
      style.setProperty("--visible-height", `${view.height}px`);
      const keyboard = window.innerHeight - view.height > 120;
      if (keyboard) style.setProperty("--safe-bottom", "0px");
      else style.removeProperty("--safe-bottom");
      // Safari moves the whole page up to show the field. The page fits by itself now.
      if (window.scrollY) window.scrollTo(0, 0);
    };
    measure();
    view.addEventListener("resize", measure);
    view.addEventListener("scroll", measure);
    return () => {
      view.removeEventListener("resize", measure);
      view.removeEventListener("scroll", measure);
      style.removeProperty("--visible-height");
      style.removeProperty("--safe-bottom");
    };
  }, [phone]);
}

/** Letters that show nothing, which could hide words from the person who sends them. */
const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u{e0000}-\u{e007f}]/gu;

/** `/work/new?text=…&folder=…` writes a message in a new flow, for the person to send. */
function useNewLink() {
  const { pathname, search, key } = useLocation();
  const navigate = useNavigate();
  const listed = useWork((s) => s.listed);
  const known = useData((s) => s.read) && listed;  // The folders as they are now, not as remembered.
  const done = useRef("");
  useEffect(() => {
    if (pathname !== "/work/new" || !known || done.current === key) return;
    done.current = key;
    navigate(LIST, { replace: true });
    const given = new URLSearchParams(search);
    // What another app shares comes as a title, a text and an address.
    const text = ["title", "text", "url"].flatMap((name) => given.get(name)?.replace(HIDDEN, "").trim() || []).join("\n").slice(0, 8000);
    const spaces = useData.getState().spaces ?? [];
    const folder = given.get("folder");
    const named = folder && spaces.find((s) => s.path === folder || s.name === folder);
    const space = named ? named.path : placeOf(spaces, useLayout.getState().space) ? useLayout.getState().space! : spaces[0]?.path;
    if (!space) return;
    void openChat(space).then((chat) => { if (chat && text) addDraft(chat.id, { text }); });
  }, [pathname, search, key, known, navigate]);
}

/** `/work/flow/<id>` opens that flow, as a notice asks for. */
export function useFlowLink() {
  useNewLink();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const wanted = /^\/work\/flow\/(.+)$/.exec(pathname)?.[1];
  const known = useWork((s) => s.listed);
  // One that began while the phone slept comes with the next list.
  const [late, setLate] = useState("");
  const session = useWork((s) => (late ? s.sessions.find((one) => one.id === late) : undefined));
  useEffect(() => {
    if (!wanted || !known) return;
    navigate(LIST, { replace: true });
    setLate(decodeURIComponent(wanted));
  }, [wanted, known, navigate]);
  useEffect(() => {
    if (!late) return;
    if (session) {
      setLate("");
      return void showSession(session);
    }
    const forget = () => setLate("");
    const timer = setTimeout(() => {
      forget();
      toast("That flow is not here. It may have been deleted.");
    }, 8000);
    const stop = useOpened.subscribe(forget);  // The person went on with something else.
    return () => { clearTimeout(timer); stop(); };
  }, [late, session]);
  // A tap on a notice, while this page is open already.
  useEffect(() => {
    const notices = navigator.serviceWorker;
    if (!notices) return;
    const onMessage = ({ data }: MessageEvent<{ open?: string }>) => { if (data?.open?.startsWith("/work/flow/")) navigate(data.open); };
    notices.addEventListener("message", onMessage);
    return () => notices.removeEventListener("message", onMessage);
  }, [navigate]);
}

/** The switch for notices on this device, or what stands in the way of them. */
function useNoticeItem(): MenuItem {
  const { supported, on, missing, busy, message, toggle } = usePush();
  const why = !window.isSecureContext ? "They need the https address. The computer shows how, under Phone."
    : !supported ? "On an iPhone, add this page to the Home Screen first and open it from there."
    : missing ? "Install flow-atelier[push] on the computer first." : undefined;
  return {
    label: on ? "Notifications are on" : "Turn on notifications", hint: why ?? (message || "When a flow needs you or ends"),
    icon: on ? <Bell /> : <BellOff />, disabled: !!why || busy, checked: on, onSelect: () => void toggle(),
  };
}

/** The head of the list: where the rest of the app is, now that there is no bar for it. */
export function ListHeader({ title, onAdd, onFind }: { title: string; onAdd: () => void; onFind?: () => void }) {
  const navigate = useNavigate();
  const { theme, toggle } = useTheme();
  const notices = useNoticeItem();
  const sessions = useWork((s) => s.sessions);
  return (
    <div className="flex h-15 shrink-0 items-center gap-1 pl-4.5 pr-1.5">
      <Logo className="mr-2 size-8 shrink-0" />
      <h1 className="flex-1 truncate font-display text-head">{title}</h1>
      {onFind && <IconButton label="Find anything" onClick={onFind}><Search /></IconButton>}
      <Menu label="More" align="end" items={[
        notices,
        { label: "Add a folder", icon: <FolderPlus />, onSelect: onAdd },
        ...readAll(sessions).slice(1),
        null,
        { label: "Conduits and runs", icon: <History />, onSelect: () => navigate("/dashboard") },
        { label: "Workflow designer", icon: <PencilRuler />, onSelect: () => navigate("/designer") },
        { label: "Task board", icon: <Kanban />, onSelect: () => navigate("/kanban") },
        null,
        { label: "Settings", icon: <Settings />, onSelect: showSettings },
        { label: "Themes", icon: <Palette />, onSelect: showThemes },
        { label: theme === "dark" ? "Light colours" : "Dark colours", icon: theme === "dark" ? <Sun /> : <Moon />, onSelect: toggle },
      ]}>
        <IconButton label="More"><EllipsisVertical /></IconButton>
      </Menu>
    </div>
  );
}

const ORDER: SessionState[] = ["blocked", "failed", "done", "working"];

/** What needs the person or goes on now, whichever folder it is in. */
export function current(sessions: Session[]): Session[] {
  const known = new Map(sessions.map((s) => [s.id, s]));
  const snoozed = snoozedOnes(sessions);
  // A flow whose subflows are at work is at work too.
  const busy = new Set<string>();
  for (const session of sessions) {
    if (session.state !== "working" && session.state !== "blocked") continue;
    for (let at = session.parent; at && !busy.has(at); at = known.get(at)?.parent) busy.add(at);
  }
  return sessions
    .map((s) => (ORDER.includes(s.state) && s.state !== "done" || !busy.has(s.id) ? s : { ...s, state: "working" as const }))
    .filter((s) => !s.archived && !snoozed.has(s.id) && ORDER.includes(s.state)
      // A subflow answers to its flow, so it is here only when it waits for the person.
      && (s.state === "blocked" || !s.parent || !known.has(s.parent)))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** Where a flow is, for a list of all folders: under another flow, or in a folder. */
export const whereIs = (session: Session, sessions: Session[], spaces: Space[] | null) =>
  (session.parent && sessions.find((s) => s.id === session.parent)?.title) || placeOf(spaces, session.space)?.name;

/** Say of all that is new that it was looked at. */
export function readAll(sessions: Session[]): (MenuItem | null)[] {
  const fresh = sessions.filter((s) => s.state === "done" || s.state === "failed");
  return fresh.length < 2 ? [] : [null, { label: "Mark all as read", icon: <CheckCheck />, onSelect: () => fresh.forEach((s) => markSeen(s.id)) }];
}

export function Now() {
  const sessions = useWork((s) => s.sessions);
  const spaces = useData((s) => s.spaces);
  const now = useMemo(() => current(sessions), [sessions]);
  if (!now.length) return null;
  return (
    <section aria-label="Now" className="mb-4">
      <h2 className="px-2 pb-1.5 font-sans text-label font-semibold text-muted-foreground">Now</h2>
      <ul className="on-page rounded-lg bg-card p-1 shadow-sm">
        {now.map((session) => (
          <li key={session.id}>
            <button type="button" onClick={() => showSession(session)} className="flex min-h-15 w-full items-start gap-3 rounded-md px-2.5 py-2 text-left active:bg-muted">
              <span className="pt-1"><StateIcon state={session.state} ended={session.ended} terminal={session.kind === "terminal"} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-item font-semibold">{session.title}</span>
                  {session.updatedAt && <span className="shrink-0 text-label text-muted-foreground">{ago(session.updatedAt)}</span>}
                </span>
                <span className="block truncate text-body text-muted-foreground">
                  {[whereIs(session, sessions, spaces), session.line].filter(Boolean).join(" · ")}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The bar above one open thing: back, its name, and what can be done with it. */
export function OpenHeader({ space, desk, onPanel, commands }: {
  space: string; desk: Desk; onPanel: (panel: SidePanel) => void; commands: (MenuItem | null)[];
}) {
  const navigate = useNavigate();
  const sessions = useWork((s) => s.sessions);
  const place = placeOf(useData((s) => s.spaces), space);
  const view = focusedPane(space)?.view ?? { kind: "start" };
  const { name, icon } = viewName(space, view, sessions);
  const session = "ref" in view ? sessions.find((s) => s.id === view.ref || s.id === RUN + view.ref) : undefined;
  const { items, box } = useSessionItems(session);
  const back = () => goBack(() => ((window.history.state as { idx?: number } | null)?.idx ? navigate(-1) : navigate(LIST, { replace: true })));
  return (
    <header className="flow-sky relative flex shrink-0 items-center gap-0.5 border-b px-1">
      <IconButton label="Back" onClick={back}><ArrowLeft /></IconButton>
      {box || (
        <Menu label="Open in this folder" heading={place?.name} className="w-72" items={[
          ...desk.tabs.flatMap((tab) => panes(tab.root).map((pane): MenuItem => {
            const { name: label, icon } = viewName(space, pane.view, sessions);
            return {
              label, icon, checked: tab.id === desk.active && pane.id === tab.focus,
              onSelect: () => useLayout.getState().edit(space, (d) => focusPane(d, tab.id, pane.id)),
            };
          })),
          null,
          { label: "All flows", icon: <List />, onSelect: () => navigate(LIST) },
        ]}>
          <button type="button" className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 text-left active:bg-muted [&>svg]:size-3.5 [&>svg]:shrink-0">
            {icon}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1 text-base font-semibold leading-5"><span className="truncate">{name}</span><ChevronDown className="size-3 shrink-0 text-muted-foreground" /></span>
              <span className="block truncate text-label text-muted-foreground">{[place?.space.name, place?.branch].filter(Boolean).join(" · ")}</span>
            </span>
          </button>
        </Menu>
      )}
      <IconButton label="Changes" onClick={() => onPanel("changes")}><GitCompare /></IconButton>
      <Menu label="More" align="end" items={[
        ...(view.kind === "chat" ? [{ label: "Find in this flow", icon: <Search />, onSelect: () => findIn(view.ref) }] : []),
        { label: "Files", icon: <Files />, onSelect: () => onPanel("files") },
        { label: "Search in files", icon: <Search />, onSelect: () => onPanel("search") },
        { label: "New flow here", icon: <MessageSquarePlus />, onSelect: () => void openChat(space) },
        { label: "New terminal", icon: <SquareTerminal />, onSelect: () => void openTerminal(space) },
        { label: "Local site", hint: "One that runs on your computer", icon: <AppWindow />, onSelect: () => open(space, { kind: "browser", ref: "" }) },
        ...commands,
        ...(items.length ? [null, ...items] : []),
        null,
        { label: "Close this", hint: "It stays in the list", icon: <X />, onSelect: () => {
          const pane = focusedPane(space);
          if (pane) void shut(space, pane).then((done) => { if (done) afterLayers(back); });
        } },
      ]}>
        <IconButton label="More"><EllipsisVertical /></IconButton>
      </Menu>
    </header>
  );
}
