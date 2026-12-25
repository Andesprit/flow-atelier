import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ChangedFile, Scope } from "./types";

/** What a pane shows. `ref` names the chat, terminal, file or run. */
export type View =
  | { kind: "start" }
  | { kind: "chat"; ref: string }
  | { kind: "terminal"; ref: string }
  | { kind: "file"; ref: string; line?: number; stamp?: number }
  /** `ref` is the repository inside the folder, or names one chat turn. */
  | { kind: "changes"; ref: string; scope?: Scope; path?: string; stamp?: number; turn?: TurnRef }
  | { kind: "run"; ref: string }
  | { kind: "workflow"; ref: string }
  | { kind: "browser"; ref: string };

/** What one chat turn or one commit changed, from the two sides around it. */
export interface TurnRef {
  /** The repository inside the folder. A turn always has the folder's own. */
  repo?: string;
  before: string;
  after: string;
  files: ChangedFile[];
  title: string;
}

export interface Pane {
  type: "pane";
  id: string;
  view: View;
}
export interface Split {
  type: "split";
  id: string;
  /** `row` puts the two sides next to each other. */
  dir: "row" | "column";
  /** The first side's share, from 0 to 1. */
  ratio: number;
  first: Node;
  second: Node;
}
export type Node = Pane | Split;

export interface Tab {
  id: string;
  root: Node;
  focus: string;
  /** The pane that fills the tab for now. */
  zoom?: string;
  /** Which was looked at after which. */
  at?: number;
}
export interface Desk {
  tabs: Tab[];
  active: string | null;
  /** The chat that was in focus last. What is said about a file or a change goes there. */
  chat?: string;
}
export const EMPTY: Desk = { tabs: [], active: null };

let counter = 0;
export const newId = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

export function panes(node: Node): Pane[] {
  return node.type === "pane" ? [node] : [...panes(node.first), ...panes(node.second)];
}

export function sameView(a: View, b: View): boolean {
  if (a.kind !== b.kind || a.kind === "start" || b.kind === "start") return false;
  return a.ref === b.ref;
}

function replace(node: Node, id: string, change: (pane: Pane) => Node | null): Node | null {
  if (node.type === "pane") return node.id === id ? change(node) : node;
  const first = replace(node.first, id, change);
  const second = replace(node.second, id, change);
  if (first === node.first && second === node.second) return node;
  // A side that closed leaves its space to the other.
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}

const withTab = (desk: Desk, id: string, change: (tab: Tab) => Tab): Desk => ({
  ...desk,
  tabs: desk.tabs.map((tab) => (tab.id === id ? change(tab) : tab)),
});

export function openTab(desk: Desk, view: View): Desk {
  const pane: Pane = { type: "pane", id: newId(), view };
  const tab: Tab = { id: newId(), root: pane, focus: pane.id };
  const at = desk.tabs.findIndex((t) => t.id === desk.active) + 1 || desk.tabs.length;
  return { ...desk, tabs: [...desk.tabs.slice(0, at), tab, ...desk.tabs.slice(at)], active: tab.id };
}

/** Show a view: where it already is, else in the empty pane in focus, else in a new tab. */
export function show(desk: Desk, view: View): Desk {
  for (const tab of desk.tabs) {
    const found = panes(tab.root).find((pane) => sameView(pane.view, view));
    if (!found) continue;
    return withTab({ ...desk, active: tab.id }, tab.id, (t) => ({
      ...t,
      focus: found.id,
      zoom: t.zoom && found.id,
      root: replace(t.root, found.id, (pane) => ({ ...pane, view }))!,
    }));
  }
  const tab = desk.tabs.find((t) => t.id === desk.active);
  const focused = tab && panes(tab.root).find((pane) => pane.id === tab.focus);
  if (tab && focused?.view.kind === "start") return setView(desk, focused.id, view);
  return openTab(desk, view);
}

export function setView(desk: Desk, paneId: string, view: View): Desk {
  return {
    ...desk,
    tabs: desk.tabs.map((tab) => ({
      ...tab,
      root: replace(tab.root, paneId, (pane) => ({ ...pane, view }))!,
    })),
  };
}

export function split(desk: Desk, paneId: string, dir: Split["dir"], view: View): Desk {
  const tab = desk.tabs.find((t) => panes(t.root).some((p) => p.id === paneId));
  if (!tab) return desk;
  const second: Pane = { type: "pane", id: newId(), view };
  return withTab(desk, tab.id, (t) => ({
    ...t,
    zoom: undefined,
    focus: second.id,
    root: replace(t.root, paneId, (first) => ({
      type: "split", id: newId(), dir, ratio: 0.5, first, second,
    }))!,
  }));
}

export function closePane(desk: Desk, paneId: string): Desk {
  const index = desk.tabs.findIndex((t) => panes(t.root).some((p) => p.id === paneId));
  if (index < 0) return desk;
  const tab = desk.tabs[index];
  const root = replace(tab.root, paneId, () => null);
  if (root) {
    const left = panes(root);
    return withTab(desk, tab.id, (t) => ({
      ...t,
      root,
      zoom: undefined,
      focus: left.some((p) => p.id === t.focus) ? t.focus : left[0].id,
    }));
  }
  const tabs = desk.tabs.filter((t) => t.id !== tab.id);
  const active =
    desk.active === tab.id ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : desk.active;
  return { ...desk, tabs, active };
}

export function closeView(desk: Desk, matches: (view: View) => boolean): Desk {
  const gone = desk.tabs.flatMap((t) => panes(t.root)).filter((p) => matches(p.view));
  return gone.reduce((result, pane) => closePane(result, pane.id), desk);
}

export function focusPane(desk: Desk, tabId: string, paneId: string): Desk {
  return withTab({ ...desk, active: tabId }, tabId, (t) =>
    t.focus === paneId ? t : { ...t, focus: paneId, zoom: t.zoom && paneId },
  );
}

export function toggleZoom(desk: Desk): Desk {
  if (!desk.active) return desk;
  return withTab(desk, desk.active, (t) =>
    t.root.type === "pane" ? t : { ...t, zoom: t.zoom ? undefined : t.focus },
  );
}

export function setRatio(desk: Desk, splitId: string, ratio: number): Desk {
  const resize = (node: Node): Node => {
    if (node.type === "pane") return node;
    if (node.id === splitId) return { ...node, ratio: Math.min(0.85, Math.max(0.15, ratio)) };
    const first = resize(node.first);
    const second = resize(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  return { ...desk, tabs: desk.tabs.map((t) => ({ ...t, root: resize(t.root) })) };
}

export function moveTab(desk: Desk, id: string, before: string | null): Desk {
  const tab = desk.tabs.find((t) => t.id === id);
  if (!tab || id === before) return desk;
  const rest = desk.tabs.filter((t) => t.id !== id);
  const at = before ? rest.findIndex((t) => t.id === before) : rest.length;
  return { ...desk, tabs: [...rest.slice(0, at), tab, ...rest.slice(at)] };
}

/** Go to the pane before or after the one in focus. */
export function stepPane(desk: Desk, step: 1 | -1): Desk {
  const tab = desk.tabs.find((t) => t.id === desk.active);
  if (!tab) return desk;
  const all = panes(tab.root);
  const at = all.findIndex((p) => p.id === tab.focus);
  return focusPane(desk, tab.id, all[(at + step + all.length) % all.length].id);
}

/** More tabs than this help nobody. The flows stay in the list. */
const TABS = 12;
/** What can go without a word: it opens again as it was. */
const LIGHT: View["kind"][] = ["chat", "run", "changes", "workflow", "start"];

/** Remember what is looked at, and put away the tabs that nobody looked at for the longest time. */
export function noted(desk: Desk): Desk {
  const tab = desk.tabs.find((t) => t.id === desk.active);
  if (!tab) return desk;
  const all = panes(tab.root);
  const focused = all.find((p) => p.id === tab.focus)?.view;
  const chats = all.flatMap(({ view }) => (view.kind === "chat" ? [view.ref] : []));
  const chat = focused?.kind === "chat" ? focused.ref : desk.chat && chats.includes(desk.chat) ? desk.chat : chats[0] ?? desk.chat;
  let { tabs } = desk;
  if (tab.at === undefined || tabs.some((t) => (t.at ?? 0) > tab.at!)) {
    const at = Math.max(0, ...tabs.map((t) => t.at ?? 0)) + 1;
    tabs = tabs.map((t) => (t === tab ? { ...t, at } : t));
  }
  const spare = tabs.filter((t) => t.id !== tab.id && t.root.type === "pane" && LIGHT.includes(t.root.view.kind))
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(0, Math.max(0, tabs.length - TABS));
  if (spare.length) tabs = tabs.filter((t) => !spare.includes(t));
  return tabs === desk.tabs && chat === desk.chat ? desk : { ...desk, tabs, chat };
}

const OWN = "atelier-flow-";

/** Open a flow in a small window, to keep beside other work. */
export const openWindow = (flow: string) =>
  window.open(`/work/flow/${encodeURIComponent(flow)}`, OWN + flow, "popup,width=560,height=860");

export type SidePanel = "files" | "changes" | "search";

interface LayoutState {
  space: string | null;
  desks: Record<string, Desk>;
  sidebar: boolean;
  panel: SidePanel | null;
  sideWidth: number;
  panelWidth: number;
  /** Folders folded in the sidebar. */
  folded: string[];
  setSpace: (space: string) => void;
  edit: (space: string, change: (desk: Desk) => Desk) => void;
  /** Go to a space and show something in it. */
  show: (space: string, view: View) => void;
  setPanel: (panel: SidePanel | null) => void;
  toggleSidebar: () => void;
  toggleFold: (space: string) => void;
}

export const useLayout = create<LayoutState>()(
  persist(
    (set) => ({
      space: null,
      desks: {},
      sidebar: true,
      panel: null,
      sideWidth: 304,
      panelWidth: 320,
      folded: [],
      setSpace: (space) => set({ space }),
      edit: (space, change) =>
        set((s) => ({ desks: { ...s.desks, [space]: noted(change(s.desks[space] ?? EMPTY)) } })),
      show: (space, view) =>
        set((s) => ({ space, desks: { ...s.desks, [space]: noted(show(s.desks[space] ?? EMPTY, view)) } })),
      setPanel: (panel) => set({ panel }),
      toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
      toggleFold: (space) =>
        set((s) => ({
          folded: s.folded.includes(space)
            ? s.folded.filter((p) => p !== space)
            : [...s.folded, space],
        })),
    }),
    {
      name: "atelier.work.layout", version: 1,
      // A flow in a window of its own leaves the tabs of the others alone.
      storage: createJSONStorage(() => (window.name.startsWith(OWN) ? sessionStorage : localStorage)),
    },
  ),
);

/** The pane that the person works in. */
export const focusedPane = (space: string, desks = useLayout.getState().desks): Pane | undefined => {
  const desk = desks[space];
  const tab = desk?.tabs.find((t) => t.id === desk.active);
  return tab && panes(tab.root).find((p) => p.id === tab.focus);
};
