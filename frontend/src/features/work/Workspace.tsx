import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AppWindow, ArrowDown, ArrowUp, BellRing, Bot, CalendarClock, Columns2, Files, GitCompare, GitPullRequest, History, Keyboard, MessageSquareDashed, MessageSquarePlus, Monitor, PanelLeft,
  PencilLine, Play, Plus, Power, RotateCw, Rows2, Search, Settings, ShieldCheck, Smartphone, Square, SquareArrowOutUpRight, SquareTerminal, Undo2, Workflow, X, Moon, Palette as Colours, Sun,
} from "lucide-react";
import { Logo } from "@/components/Logo";
import { HERE } from "@/config/env";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useTheme } from "@/context/ThemeContext";
import { TIGHT, useIsMobile } from "@/hooks/useIsMobile";
import { ActiveWork } from "@/layout/ActiveWork";
import { PageLinks } from "@/layout/NavBar";
import { cn } from "@/lib/cn";
import { showThemes } from "@/theme/ThemesButton";
import { act, chooseWorkflow, open, openChat, openLoose, openTerminal, restart, runAction, showSession } from "./actions";
import { api } from "./api";
import { nextWaiting, useAttention } from "./attention";
import { ChangesPanel } from "./ChangesPanel";
import { CommandMenu, OpenIn, useEditors, useFolder } from "./Commands";
import { filesChanged, loadSpaces, placeOf, useData, usePoll } from "./data";
import { askConnect, ConnectDialog } from "./Computers";
import { AddFolder, LostDialog, SettingsDialog, showSettings } from "./dialogs";
import { FilesPanel, SearchPanel } from "./FilesPanel";
import { findIn, stepMessage } from "./Find";
import { IssuesDialog, showIssues } from "./Issues";
import {
  EMPTY, focusedPane, focusPane, moveTab, openTab, panes, stepPane, toggleZoom, useLayout, type SidePanel, type Tab,
} from "./layout";
import { isMac, pressed, useKeys, writes } from "./keys";
import { keep } from "./last";
import { LaterDialogs, showPlans } from "./Later";
import { MoveDialog } from "./Move";
import { Palette, type Command } from "./Palette";
import { PastDialog, showPast } from "./Past";
import { PlacesDialog } from "./Places";
import { reopen, shut, splitHere, Start, TabPanes, useViewName } from "./Panes";
import { OpenHeader, useFlowLink, usePhoneRoute, useVisibleHeight } from "./Phone";
import { DeleteDialog, useChosen } from "./SessionMenu";
import { ShortcutsDialog, showShortcuts, slot } from "./Shortcuts";
import { Sidebar } from "./Sidebar";
import { SnoozeDialog } from "./Snooze";
import { connect, mainFlow, useWork } from "./store";
import { canTurnInto, turnInto, TurnIntoDialog } from "./TurnInto";
import { keyOf, useUnsaved } from "./unsaved";
import { IconButton, isFree, Menu, openMenu, stepRows, toFront, type MenuItem } from "./ui";

const PhoneDialog = lazy(() => import("./PhoneDialog"));

// Tabs already looked at stay alive behind the current one, so going back is instant.
const KEPT_TABS = 12;

const session = (id: string) => useWork.getState().sessions.find((s) => s.id === id);

const PANELS: { id: SidePanel; name: string; icon: typeof Files; shortcut: string }[] = [
  { id: "files", name: "Files", icon: Files, shortcut: "Mod+Shift+E" },
  { id: "changes", name: "Changes", icon: GitCompare, shortcut: "Mod+Shift+G" },
  { id: "search", name: "Search in files", icon: Search, shortcut: "Mod+Shift+F" },
];

export default function Workspace() {
  const link = useWork((s) => s.link);
  const refusal = useWork((s) => s.refusal);
  const { spaces, read, error } = useData();
  const chosen = useLayout((s) => s.space);
  const phone = useIsMobile();

  useEffect(connect, []);
  usePoll(useCallback(() => void loadSpaces(), []), 15_000);
  useAttention();

  // A file dropped where nothing takes it would open in place of this page.
  useEffect(() => {
    const stay = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", stay);
    window.addEventListener("drop", stay);
    return () => { window.removeEventListener("dragover", stay); window.removeEventListener("drop", stay); };
  }, []);

  // A turn or a run that ends has probably changed files.
  const working = useWork((s) => s.sessions.filter((x) => x.kind !== "terminal" && x.state === "working").map((x) => x.id).join());
  const before = useRef(working);
  useEffect(() => {
    if (before.current.split(",").some((id) => id && !working.includes(id))) filesChanged();
    before.current = working;
  }, [working]);

  const place = placeOf(spaces, chosen);
  const lost = read && !!spaces?.length && !place;
  useEffect(() => {
    if (!lost) return;
    let here = true;
    // It may be newer than the list, such as a worktree that an agent just made.
    void loadSpaces().then((found) => {
      if (here && found.length && !useData.getState().error && !placeOf(found, chosen)) useLayout.getState().setSpace(found[0].path);
    });
    return () => { here = false; };
  }, [lost, chosen]);
  useEffect(() => {
    const leave = () => {
      if (document.hidden && read && useWork.getState().link === "open") keep({ sessions: useWork.getState().sessions, spaces });
    };
    document.addEventListener("visibilitychange", leave);
    return () => document.removeEventListener("visibilitychange", leave);
  }, [read, spaces]);

  const problem = link === "refused" ? refusal : error;
  if (problem && !spaces) {
    return <p role="alert" className="mx-auto max-w-xl p-8 text-sm">{problem}</p>;
  }
  if (!spaces) return <p role="status" className="p-8 text-body text-muted-foreground">Opening the workspace…</p>;
  return (
    <Shell space={place ? chosen! : null} phone={phone} lost={link === "lost"} refused={link === "refused" ? refusal : ""} />
  );
}

function Shell({ space, phone, lost, refused }: { space: string | null; phone: boolean; lost: boolean; refused: string }) {
  const { sidebar, panel, sideWidth, panelWidth, setPanel, toggleSidebar, edit } = useLayout();
  const desk = useLayout((s) => (space ? s.desks[space] : undefined)) ?? EMPTY;
  const [palette, setPalette] = useState<"all" | "files" | null>(null);
  const [adding, setAdding] = useState(false);
  const [pairing, setPairing] = useState(false);
  const navigate = useNavigate();
  const { theme, toggle } = useTheme();
  const tight = useIsMobile(TIGHT);
  const side = useRef<HTMLElement>(null);
  useEffect(() => { if (!panel && isFree()) toFront(); }, [panel]);
  // A step in the history, so that Back closes it, and comes back to it from what was opened there.
  const { pathname, state } = useLocation();
  const drawer = (phone && (state as { drawer?: SidePanel } | null)?.drawer) || null;
  // On a phone the list of flows and what is open are two screens.
  const listed = usePhoneRoute(phone);
  useFlowLink();
  useVisibleHeight(phone);
  const tab = desk.tabs.find((t) => t.id === desk.active);
  const view = tab && panes(tab.root).find((p) => p.id === tab.focus)?.view;

  const of = view?.kind === "chat" && !listed ? view.ref : null;

  const showPanel = useCallback((name: SidePanel) => {
    if (phone) navigate(pathname, { state: { ...state, drawer: name } });
    else setPanel(useLayout.getState().panel === name ? null : name);
  }, [phone, setPanel, navigate, pathname, state]);
  const editors = useEditors();
  const actions = useFolder(space)?.actions;
  const commands = useMemo((): Command[] => {
    const here = (run: (space: string) => void) => () => { if (space) run(space); };
    const flow = of ?? "";
    return [
      { id: "chat", name: "New flow", shortcut: "Alt+N", icon: <MessageSquarePlus />, run: here((s) => void openChat(mainFlow(flow)?.space ?? s)) },
      { id: "loose", name: "New flow without a project", shortcut: "Mod+Alt+N", icon: <MessageSquareDashed />, run: () => void openLoose() },
      { id: "terminal", name: "New terminal", shortcut: "Mod+J", icon: <SquareTerminal />, run: here((s) => void openTerminal(s)) },
      { id: "workflow", name: "Run a workflow", icon: <Workflow />, run: here((s) => chooseWorkflow(s)) },
      { id: "browser", name: "View a local site", icon: <AppWindow />, run: here((s) => open(s, { kind: "browser", ref: "" }, "row")) },
      { id: "next", name: "Go to the next that needs you", shortcut: "Alt+U", icon: <BellRing />, run: nextWaiting },
      ...([
        { id: "find", name: "Find in this flow", shortcut: "Mod+F", icon: <Search />, run: () => findIn(flow) },
        { id: "before", name: "Go to your message before", shortcut: "Alt+ArrowUp", icon: <ArrowUp />, run: () => stepMessage(flow, -1) },
        { id: "after", name: "Go to your message after", shortcut: "Alt+ArrowDown", icon: <ArrowDown />, run: () => stepMessage(flow, 1) },
        { id: "write", name: "Write a message", shortcut: "Alt+I", icon: <PencilLine />, run: () => document.querySelector<HTMLElement>(`[data-composer="${flow}"] textarea`)?.focus() },
        { id: "agent", name: "Choose who answers", shortcut: "Alt+A", icon: <Bot />, run: () => choose(flow, "agent") },
        { id: "model", name: "Choose the model", shortcut: "Alt+M", icon: <Bot />, run: () => choose(flow, "model") },
        { id: "effort", name: "Choose the effort", shortcut: "Alt+E", icon: <Bot />, run: () => choose(flow, "thought_level") },
        { id: "level", name: "Choose what the agent may do", shortcut: "Alt+P", icon: <ShieldCheck />, run: () => choose(flow, "level") },
        { id: "turn-into", name: "Turn this flow into a workflow", hint: "To run it again with other inputs", icon: <Workflow />, run: () => { const it = session(flow); if (canTurnInto(it)) turnInto(it); } },
        { id: "stop", name: "Stop the agent", shortcut: "Mod+.", icon: <Square />, run: () => { if (["working", "blocked"].includes(session(flow)?.state ?? "")) void act(api.stop(flow)); } },
        { id: "restart", name: "Start the agent again", hint: "It reads its skills and settings anew", icon: <RotateCw />, run: () => void restart(flow) },
      ] as Command[]).map((command) => ({ ...command, off: !of })),
      ...(phone ? [] : [
        { id: "right", name: "Split to the right", shortcut: "Mod+\\", icon: <Columns2 />, run: here((s) => splitHere(s, "row")) },
        { id: "down", name: "Split down", shortcut: "Mod+Shift+\\", icon: <Rows2 />, run: here((s) => splitHere(s, "column")) },
        { id: "zoom", name: "Fill the tab with this pane", shortcut: "Alt+Z", run: here((s) => edit(s, toggleZoom)) },
        { id: "close", name: "Close this pane", shortcut: "Alt+W", run: here((s) => { const pane = focusedPane(s); if (pane) void shut(s, pane); }) },
        { id: "reopen", name: "Open again what was closed last", shortcut: "Alt+R", icon: <Undo2 />, run: reopen },
        { id: "below", name: "Go to the flow below in the list", shortcut: "Alt+J", icon: <ArrowDown />, run: () => stepFlow(1) },
        { id: "above", name: "Go to the flow above in the list", shortcut: "Alt+K", icon: <ArrowUp />, run: () => stepFlow(-1) },
        { id: "shortcuts", name: "Keyboard shortcuts", shortcut: "Mod+/", icon: <Keyboard />, run: showShortcuts },
        { id: "sidebar", name: "Show or hide the sidebar", shortcut: "Mod+B", icon: <PanelLeft />, run: toggleSidebar },
      ]),
      ...PANELS.map((p): Command => ({ id: p.id, name: p.name, shortcut: p.shortcut, icon: <p.icon />, run: () => {
        showPanel(p.id);
        // The search has a box of its own to write in.
        if (p.id !== "search") setTimeout(() => side.current?.focus());
      } })),
      ...(actions ?? []).map((action): Command => ({
        id: `action ${action.name}`, name: action.name, hint: action.command, icon: <Play />, run: here((s) => void runAction(s, action)),
      })),
      ...(HERE ? editors : []).map((editor): Command => ({
        id: `editor ${editor.id}`, name: `Open in ${editor.name}`, icon: <SquareArrowOutUpRight />, run: here((s) => void act(api.openIn(editor.id, s))),
      })),
      { id: "issues", name: "Issues and pull requests", icon: <GitPullRequest />, run: here(showIssues) },
      { id: "past", name: "Earlier conversations with agents", icon: <History />, run: here(showPast) },
      { id: "plans", name: "Planned messages", icon: <CalendarClock />, run: showPlans },
      { id: "folder", name: "Add a folder, or start a project", run: () => setAdding(true) },
      ...(HERE ? [{ id: "phone", name: "Use on your phone", icon: <Smartphone />, run: () => setPairing(true) },
        { id: "computer", name: "Connect another computer", icon: <Monitor />, run: askConnect },
        { id: "login", name: "Start Atelier when I sign in", icon: <Power />, run: () => setPairing(true) }] : []),
      { id: "themes", name: "Themes", hint: "Choose how the app looks, or make your own", icon: <Colours />, run: showThemes },
      { id: "theme", name: `Theme: ${theme === "dark" ? "light" : "dark"} colours`, icon: theme === "dark" ? <Sun /> : <Moon />, run: toggle },
      { id: "settings", name: "Settings", shortcut: "Mod+,", icon: <Settings />, run: showSettings },
      { id: "designer", name: "Open the workflow designer", run: () => navigate("/designer") },
      { id: "dashboard", name: "Open the run history", run: () => navigate("/dashboard") },
    ];
  }, [space, of, edit, showPanel, toggleSidebar, navigate, editors, actions, phone, theme, toggle]);
  useShortcuts(space, commands, setPalette);

  const panelBody = (name: SidePanel | null) =>
    !space || !name ? null
      : name === "files" ? <FilesPanel space={space} active={view?.kind === "file" ? view.ref : undefined} />
      : name === "changes" ? <ChangesPanel space={space} />
      : <SearchPanel space={space} />;

  const trouble = (lost || refused) && (
    <p role="status" className="shrink-0 border-b border-warning bg-card px-3 py-1.5 text-body">
      {refused || "The connection to Atelier was lost. Trying again…"}
    </p>
  );

  const dialogs = (
    <>
      <Palette mode={palette} onClose={() => setPalette(null)} commands={commands} space={space} flow={of} />
      <AddFolder opened={adding} onClose={() => setAdding(false)} />
      <LaterDialogs /><DeleteDialog /><TurnIntoDialog /><MoveDialog /><LostDialog /><PastDialog /><PlacesDialog /><IssuesDialog /><ConnectDialog /><SnoozeDialog /><SettingsDialog />
      <ShortcutsDialog commands={commands} />
      {pairing && <Suspense fallback={null}><PhoneDialog onClose={() => setPairing(false)} /></Suspense>}
    </>
  );

  if (phone) {
    const saved = (actions ?? []).map((action): MenuItem => ({
      label: action.name, hint: action.command, icon: <Play />, onSelect: () => { if (space) void runAction(space, action); },
    }));
    return (
      <div className={cn("flex h-full flex-col overflow-hidden pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]", listed ? "on-frame bg-frame" : "bg-background")} data-testid="workspace">
        {!listed && space && <OpenHeader space={space} desk={desk} onPanel={showPanel} commands={saved} />}
        {trouble}
        <div hidden={!listed} className="relative min-h-0 flex-1">
          <Sidebar phone hidden={!listed} onFind={() => setPalette("all")} />
          {space && <NewFlow space={space} />}
        </div>
        <div hidden={listed} className="flex min-h-0 flex-1 flex-col">
          <Stage space={space} active={desk.active} phone shown={!listed} />
        </div>
        <Sheet open={drawer !== null} onOpenChange={(next) => !next && navigate(-1)}>
          <SheetContent side="right" aria-describedby={undefined} className="w-[92%] pt-11 sm:max-w-sm">
            <SheetTitle className="sr-only">{PANELS.find((p) => p.id === drawer)?.name ?? ""}</SheetTitle>
            {panelBody(drawer)}
          </SheetContent>
        </Sheet>
        {dialogs}
      </div>
    );
  }
  // A narrow window has no room for both sides.
  const beside = sidebar && !(tight && panel);
  return (
    <div className="flex h-full overflow-hidden" data-testid="workspace">
      {beside && (
        <aside className="on-frame relative flex shrink-0 flex-col" style={{ width: sideWidth }}>
          <div className="flex h-15 shrink-0 items-center gap-0.5 pl-4.5 pr-3">
            <Logo className="mr-2.5 size-7 shrink-0" />
            <span className="min-w-0 flex-1 truncate font-display text-xl font-semibold">Flow Atelier</span>
            <IconButton label="Find anything" shortcut="Mod+K" onClick={() => setPalette("all")}><Search /></IconButton>
            {space && <IconButton label="New flow" shortcut="Alt+N" onClick={() => void openChat(space)}><Plus /></IconButton>}
          </div>
          <div className="flow-list relative min-h-0 flex-1"><div aria-hidden className="flow-hills" /><Sidebar onPhone={() => setPairing(true)} /></div>
          <footer className="flow-ground relative flex shrink-0 flex-wrap items-center gap-0.5 border-t px-2.5 py-2">
            <span className="basis-full empty:hidden"><ActiveWork /></span>
            <PageLinks />
            <IconButton label="Themes" onClick={showThemes}><Colours /></IconButton>
            <IconButton label="Settings" shortcut="Mod+," onClick={showSettings}><Settings /></IconButton>
          </footer>
          <Edge at="right" label="Resize the sidebar" width={sideWidth} onResize={(width) => useLayout.setState({ sideWidth: width })} />
        </aside>
      )}
      <div className={cn("my-2.5 mr-2.5 flex min-w-0 flex-1 overflow-hidden rounded-lg bg-background shadow-md", !beside && "ml-2.5")}>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flow-sky relative flex shrink-0 items-center gap-1 border-b px-3">
          {!sidebar && <IconButton label="Show the sidebar" shortcut="Mod+B" onClick={toggleSidebar}><PanelLeft /></IconButton>}
          {space && <Tabs space={space} tabs={desk.tabs} active={desk.active} />}
          <span className="flex-1" />
          {space && (
            <span className="flex items-center gap-0.5">
              <CommandMenu space={space} />
              {HERE && <OpenIn space={space} file={view?.kind === "file" ? view.ref : undefined} line={view?.kind === "file" ? view.line : undefined} />}
              {tab && (
                <IconButton label="Split to the right" shortcut="Mod+\" onClick={() => splitHere(space, "row")}><Columns2 /></IconButton>
              )}
              {PANELS.map(({ id, name, icon: Icon, shortcut }) => (
                <IconButton key={id} label={name} shortcut={shortcut} aria-pressed={panel === id} onClick={() => showPanel(id)}><Icon /></IconButton>
              ))}
            </span>
          )}
        </div>
        {trouble}
        <Stage space={space} active={desk.active} phone={false} shown />
      </div>
      {panel && space && (
        <aside ref={side} tabIndex={-1} onKeyDown={stepRows} className="relative shrink-0 border-l border-border outline-none" style={{ width: panelWidth }} aria-label={PANELS.find((p) => p.id === panel)?.name}>
          <Edge at="left" label="Resize the panel" width={panelWidth} onResize={(width) => useLayout.setState({ panelWidth: width })} />
          {panelBody(panel)}
        </aside>
      )}
      </div>
      {dialogs}
    </div>
  );
}

/** The button a thumb reaches: a new flow, in the folder used last. */
function NewFlow({ space }: { space: string }) {
  // What to do with the chosen flows stands there.
  if (useChosen((s) => s.ids.length > 0)) return null;
  return (
    <>
      {/* The list fades out below the button. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[calc(6.5rem+var(--safe-bottom))] bg-gradient-to-t from-frame from-45%" />
      <button type="button" onClick={() => void openChat(space)}
        className="absolute bottom-[calc(1rem+var(--safe-bottom))] right-4 inline-flex h-13 items-center gap-2 rounded-lg bg-primary px-5 text-item font-semibold text-primary-foreground shadow-lg active:brightness-90">
        <MessageSquarePlus className="size-4.5" /> New flow
      </button>
    </>
  );
}

/** Every tab looked at lately, with only the current one on show. */
function Stage({ space, active, phone, shown: onShow }: {
  space: string | null; active: string | null; phone: boolean;
  /** False while a phone shows the list instead. */
  shown: boolean;
}) {
  const desks = useLayout((s) => s.desks);
  const [kept, setKept] = useState<{ space: string; tab: string }[]>([]);
  const now = space && active ? { space, tab: active } : null;
  useEffect(() => {
    if (!now) return;
    setKept((was) => [now, ...was.filter((k) => k.tab !== now.tab)].slice(0, KEPT_TABS));
  }, [now?.space, now?.tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = now && !kept.some((k) => k.tab === now.tab) ? [now, ...kept] : kept;
  // A steady order keeps React from moving panes about in the page.
  const live = shown.flatMap((k) => {
    const tab = desks[k.space]?.tabs.find((t) => t.id === k.tab);
    return tab ? [{ space: k.space, tab }] : [];
  }).sort((a, b) => (a.tab.id < b.tab.id ? -1 : 1));
  return (
    <div className="relative min-h-0 flex-1">
      {space && !active && <Start space={space} />}
      {!space && <p className="p-8 text-body text-muted-foreground">Add a folder to start.</p>}
      {live.map((item) => (
        <TabPanes key={item.tab.id} tab={item.tab} space={item.space} single={phone}
          visible={onShow && item.space === space && item.tab.id === active} />
      ))}
    </div>
  );
}

function Tabs({ space, tabs, active }: { space: string; tabs: Tab[]; active: string | null }) {
  const { edit } = useLayout.getState();
  return (
    <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Open tabs">
      {tabs.map((tab) => <TabButton key={tab.id} tab={tab} space={space} active={tab.id === active} only={tabs.length === 1} />)}
      <span className="sticky right-0 flex items-center rounded-sm bg-background">
        <Menu label="Open in a new tab" items={[
          { label: "Flow", icon: <MessageSquarePlus />, shortcut: "Alt+N", onSelect: () => void openChat(space) },
          { label: "Terminal", icon: <SquareTerminal />, shortcut: "Mod+J", onSelect: () => void openTerminal(space) },
          { label: "Workflow", icon: <Workflow />, onSelect: () => edit(space, (desk) => openTab(desk, { kind: "workflow", ref: "" })) },
          { label: "Local site", icon: <AppWindow />, onSelect: () => edit(space, (desk) => openTab(desk, { kind: "browser", ref: "" })) },
        ]}>
          <IconButton label="Open in a new tab"><Plus /></IconButton>
        </Menu>
      </span>
    </div>
  );
}

function TabButton({ tab, space, active, only }: {
  tab: Tab; space: string; active: boolean;
  /** Nothing else is open, so it is the title of the page. */
  only: boolean;
}) {
  const all = panes(tab.root);
  const pane = all.find((p) => p.id === tab.focus) ?? all[0];
  const { name, icon } = useViewName(space, pane.view);
  const { edit } = useLayout.getState();
  const button = useRef<HTMLDivElement>(null);
  useEffect(() => { if (active) button.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [active, name]);
  const unsaved = useUnsaved((s) => all.some(({ view }) => view.kind === "file" && keyOf(space, view.ref) in s));
  const close = async () => { for (const each of all) await shut(space, each); };
  const closeAll = async (which: (tabs: Tab[]) => Tab[]) => {
    const { tabs } = useLayout.getState().desks[space];
    for (const each of which(tabs).flatMap((one) => panes(one.root))) if (!(await shut(space, each))) return;
  };
  return (
    <div
      ref={button}
      onContextMenu={openMenu}
      draggable
      onDragStart={(e) => e.dataTransfer.setData("application/x-atelier-tab", tab.id)}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-atelier-tab")) e.preventDefault(); }}
      onDrop={(e) => {
        const from = e.dataTransfer.getData("application/x-atelier-tab");
        if (from) { e.preventDefault(); edit(space, (desk) => moveTab(desk, from, tab.id)); }
      }}
      onAuxClick={(e) => { if (e.button === 1) void close(); }}
      className={cn("group/tab relative flex h-9 scroll-mr-11 items-center rounded-sm pr-1 transition-colors pointer-coarse:h-10",
        only ? "min-w-0 font-display text-lg font-semibold" : cn("max-w-56 shrink-0 text-body", active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"))}
    >
      <button type="button" role="tab" aria-selected={active} title={name}
        onClick={() => edit(space, (desk) => focusPane(desk, tab.id, tab.focus))}
        className="flex h-full min-w-0 items-center gap-2 pl-2.5 pr-1 outline-offset-[-2px] [&>svg]:size-3.5 [&>svg]:shrink-0">
        {icon}
        <span className="truncate">{name}</span>
        {all.length > 1 && <span className="shrink-0 text-micro text-muted-foreground">+{all.length - 1}</span>}
        {unsaved && <span role="img" aria-label="Not saved" title="Not saved" className="size-1.5 shrink-0 rounded-full bg-primary" />}
      </button>
      <Menu label={`Actions for the tab ${name}`} className="w-52" items={[
        { label: "Close", icon: <X />, onSelect: () => void close() },
        { label: "Close the others", onSelect: () => void closeAll((tabs) => tabs.filter((one) => one.id !== tab.id)) },
        { label: "Close those to the right", onSelect: () => void closeAll((tabs) => tabs.slice(tabs.findIndex((one) => one.id === tab.id) + 1)) },
      ]}>
        <button type="button" tabIndex={-1} aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-0" />
      </Menu>
      <IconButton label={`Close ${name}`} onClick={() => void close()}
        className={cn("size-5 focus-visible:opacity-100 group-hover/tab:opacity-100 pointer-coarse:size-8 pointer-coarse:opacity-100", !active && "opacity-0")}><X className="size-3!" /></IconButton>
    </div>
  );
}

/** The line at the side of a panel that changes its width. */
function Edge({ at, label, width, onResize }: { at: "left" | "right"; label: string; width: number; onResize: (width: number) => void }) {
  const clamp = (value: number) => onResize(Math.round(Math.min(560, Math.max(180, value))));
  const sign = at === "right" ? 1 : -1;
  return (
    <div role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuenow={width}
      onPointerDown={(event) => {
        event.preventDefault();
        const handle = event.currentTarget;
        const from = event.clientX;
        handle.setPointerCapture(event.pointerId);
        const move = (e: PointerEvent) => clamp(width + sign * (e.clientX - from));
        handle.addEventListener("pointermove", move);
        handle.addEventListener("lostpointercapture", () => handle.removeEventListener("pointermove", move), { once: true });
      }}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
        if (step) { e.preventDefault(); clamp(width + sign * step); }
      }}
      className={cn("absolute inset-y-0 z-[3] w-1.5 cursor-col-resize touch-none transition-colors hover:bg-primary/50 focus-visible:bg-primary focus-visible:outline-none",
        at === "right" ? "-right-[3px]" : "-left-[3px]")} />
  );
}

/** Go to the flow above or below in the list. */
function stepFlow(by: 1 | -1) {
  const rows = [...document.querySelectorAll<HTMLElement>("nav li[data-session]")];
  const at = rows.findIndex((row) => row.getAttribute("aria-current"));
  const next = rows[at < 0 ? (by > 0 ? 0 : rows.length - 1) : at + by];
  const session = useWork.getState().sessions.find((s) => s.id === next?.dataset.session);
  if (!session) return;
  next.scrollIntoView({ block: "nearest" });
  showSession(session);
}

/** Open one of the choices under the message of a flow. */
const choose = (flow: string, what: string) =>
  document.querySelector<HTMLElement>(`[data-composer="${flow}"] [data-pick="${what}"]`)?.click();

function useShortcuts(space: string | null, commands: Command[], setPalette: (mode: "all" | "files") => void) {
  const own = useKeys((s) => s.own);
  useEffect(() => {
    const byKeys = new Map(commands.filter((c) => !c.off).map((c) => [own[slot(c)] ?? c.shortcut, c.run]));
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const wanted = pressed(event);
      // Dialogs keep their keys.
      if (!wanted || writes(event) || document.querySelector("[role=dialog][data-state=open]")) return;
      // Control keys belong to the program in a terminal.
      if (!isMac && event.ctrlKey && !event.shiftKey && (event.target as HTMLElement).closest?.(".xterm")) return;
      const run = (work: () => void) => {
        event.preventDefault();
        event.stopPropagation();
        work();
      };
      if (wanted === "Mod+K" || wanted === "Mod+Shift+P") return run(() => setPalette("all"));
      if (wanted === "Mod+P") return run(() => setPalette("files"));
      const { edit } = useLayout.getState();
      const digit = /^Alt\+([1-9])$/.exec(wanted);
      if (digit && space) {
        return run(() => edit(space, (desk) => (desk.tabs[Number(digit[1]) - 1] ? { ...desk, active: desk.tabs[Number(digit[1]) - 1].id } : desk)));
      }
      if ((wanted === "Alt+[" || wanted === "Alt+]") && space) return run(() => edit(space, (desk) => stepPane(desk, wanted === "Alt+]" ? 1 : -1)));
      // In a text they move the cursor.
      if (wanted.includes("Arrow") && (event.target as HTMLInputElement).value) return;
      const work = byKeys.get(wanted);
      if (work) run(work);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [space, commands, setPalette, own]);
}
