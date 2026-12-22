import { toast } from "sonner";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api, reason, type Message } from "./api";
import { filesChanged, loadRuns, loadSpaces, useData } from "./data";
import { closeView, EMPTY, panes, setView, split, useLayout, type Split, type View } from "./layout";
import { useWork } from "./store";
import type { ChangedFile, Harness, Level, Session } from "./types";

/** Say why something failed; the caller goes on with `undefined`. */
export async function act<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    toast.error(reason(error));
    return undefined;
  }
}

interface Prefs {
  harness: string | null;
  level: Level;
  /** The model and other options last chosen for each agent. */
  picked: Record<string, Record<string, string>>;
  /** Show diffs with the old and new text side by side. */
  sideBySide: boolean;
}

export const usePrefs = create<Prefs>()(
  persist((): Prefs => ({ harness: null, level: "edits", picked: {}, sideBySide: false }), {
    name: "atelier.work.prefs", version: 1,
  }),
);

export interface Draft {
  text: string;
  images: { mime: string; data: string }[];
}
const NOTHING: Draft = { text: "", images: [] };

/** Messages being written, kept when a tab closes or the page reloads. */
export const useDrafts = create<{ drafts: Record<string, Draft> }>()(
  persist((): { drafts: Record<string, Draft> } => ({ drafts: {} }), {
    name: "atelier.work.drafts", version: 1,
    // Pictures are too large for the browser's store.
    partialize: ({ drafts }) => ({
      drafts: Object.fromEntries(
        Object.entries(drafts).map(([id, draft]) => [id, { ...draft, images: [] }]),
      ),
    }),
  }),
);

export const useDraft = (id: string): Draft => useDrafts((s) => s.drafts[id]) ?? NOTHING;

export function setDraft(id: string, change: Partial<Draft> | null) {
  useDrafts.setState(({ drafts }) => {
    const { [id]: was = NOTHING, ...rest } = drafts;
    return { drafts: change ? { ...rest, [id]: { ...was, ...change } } : rest };
  });
}

/** Take a message that was sent out of the draft, keeping what was written meanwhile. */
export function clearSent(id: string, sent: Draft): Draft | null {
  const { text, images } = useDrafts.getState().drafts[id] ?? NOTHING;
  const left = {
    text: text.startsWith(sent.text) ? text.slice(sent.text.length).trimStart() : text,
    images: images.filter((image) => !sent.images.includes(image)),
  };
  const rest = left.text || left.images.length ? left : null;
  setDraft(id, rest);
  return rest;
}

let harnesses: Promise<Harness[]> | undefined;
export function loadAgents(): Promise<Harness[]> {
  harnesses ??= api.agents().catch((error) => {
    harnesses = undefined;
    throw error;
  });
  return harnesses;
}

async function agentToUse(): Promise<string> {
  const known = await loadAgents();
  const usable = known.filter((h) => h.available);
  const last = usePrefs.getState().harness;
  const chosen =
    usable.find((h) => h.id === last) ?? usable.find((h) => h.favourite) ?? usable[0];
  if (!chosen) throw new Error("No coding agent is installed. Install Claude Code, Codex or another one.");
  return chosen.id;
}

/** Start a chat. Without a message it only gets the agent ready. */
export async function newChat(space: string, message?: Message, harness?: string): Promise<Session | undefined> {
  return act((async () => {
    const id = harness ?? (await agentToUse());
    const { level, picked } = usePrefs.getState();
    const session = await api.newChat({
      space, harness: id, level, message, picked: Object.entries(picked[id] ?? {}),
    });
    know(session);
    return session;
  })());
}

/** The socket says so too, but the pane that opens next needs it now. */
function know(session: Session) {
  useWork.setState((s) =>
    s.sessions.some((known) => known.id === session.id) ? s : { sessions: [...s.sessions, session] },
  );
}

type Where = "tab" | Split["dir"] | { pane: string };

/** Show a view in its folder: in a tab, beside the pane in focus, or in one pane. */
export function open(space: string, view: View, where: Where = "tab") {
  const layout = useLayout.getState();
  if (where === "tab") return layout.show(space, view);
  layout.setSpace(space);
  layout.edit(space, (desk) => {
    if (typeof where === "object") return setView(desk, where.pane, view);
    const tab = desk.tabs.find((t) => t.id === desk.active);
    return tab ? split(desk, tab.focus, where, view) : desk;
  });
  if (!useLayout.getState().desks[space]?.tabs.length) layout.show(space, view);
}

export async function openChat(space: string, where?: Where) {
  const session = await newChat(space);
  if (session) open(space, { kind: "chat", ref: session.id }, where);
  return session;
}

export async function openTerminal(space: string, where?: Where) {
  const session = await act(api.newTerminal(space));
  if (!session) return;
  know(session);
  open(space, { kind: "terminal", ref: session.id }, where);
}

let stamp = 0;
export const openFile = (space: string, path: string, line?: number) =>
  open(space, { kind: "file", ref: path, line, stamp: (stamp += 1) });

/** An agent names files from its folder, or by their whole path. */
export function openNamed(space: string, path: string, line?: number) {
  openFile(space, path.startsWith(`${space}/`) ? path.slice(space.length + 1) : path.replace(/^\.\//, ""), line);
}

export function showSession(session: Session) {
  open(session.space, { kind: session.kind === "agent" ? "chat" : "terminal", ref: session.id });
}

/** Close a session for good, and the panes that show it. */
export async function closeSession(session: Session) {
  const done = await act(
    (session.kind === "agent" ? api.deleteChat(session.id) : api.closeTerminal(session.id)).then(() => true),
  );
  if (!done) return;
  setDraft(session.id, null);
  forget(session.space, session.id);
}

export async function archive(session: Session, archived: boolean) {
  await act(api.changeChat(session.id, { archived }));
  if (archived) forget(session.space, session.id);
}

function forget(space: string, id: string) {
  useLayout.getState().edit(space, (desk) =>
    closeView(desk, (view) => (view.kind === "chat" || view.kind === "terminal") && view.ref === id));
}

/** The chat that a comment or an error should go to. */
function chatFor(space: string): Session | undefined {
  const { sessions } = useWork.getState();
  const desk = useLayout.getState().desks[space] ?? EMPTY;
  const tab = desk.tabs.find((t) => t.id === desk.active);
  const shown = tab ? panes(tab.root).flatMap((p) => (p.view.kind === "chat" ? [p.view.ref] : [])) : [];
  const chats = sessions
    .filter((s) => s.kind === "agent" && s.space === space && !s.archived)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return chats.find((s) => shown.includes(s.id)) ?? chats[0];
}

/** Add text to the message being written to an agent, and show that chat. A `new` one opens beside the pane in focus. */
export async function tellAgent(space: string, text: string, to: "latest" | "new" = "latest") {
  const chat = (to === "new" ? undefined : chatFor(space)) ?? (await newChat(space));
  if (!chat) return;
  const was = useDrafts.getState().drafts[chat.id]?.text ?? "";
  setDraft(chat.id, { text: was.trim() ? `${was.trimEnd()}\n\n${text}` : text });
  open(space, { kind: "chat", ref: chat.id }, to === "new" ? "row" : "tab");
}

export async function addSpace(path: string) {
  const added = await act(api.addSpace(path));
  if (!added) return false;
  await loadSpaces();
  useLayout.getState().setSpace(added.path);
  return true;
}

export async function removeWorktree(space: string, path: string, force = false): Promise<void> {
  const done = await act(api.removeWorktree(space, path, force).then(() => true));
  if (!done) return;
  if (useLayout.getState().space === path) useLayout.getState().setSpace(space);
  await loadSpaces();
}

export async function startRun(
  space: string, conduit: string, inputs: Record<string, string>, digest: string | undefined, where: Where,
) {
  const started = await act(api.startRun(space, conduit, inputs, digest));
  if (!started) return false;
  open(space, { kind: "run", ref: started.flowId }, where);
  void loadRuns();
  return true;
}

/** Every name a change touches: a renamed file has two. */
export const namesOf = (file: ChangedFile) => (file.oldPath ? [file.oldPath, file.path] : [file.path]);

export async function discard(space: string, repo: string, file: ChangedFile) {
  const done = await act(api.discard(space, repo, namesOf(file)));
  if (!done) return;
  filesChanged();
  toast(`Discarded changes in ${file.path}`, {
    duration: 15_000,
    action: {
      label: "Undo",
      onClick: () => void act(api.restore(space, repo, done.snapshot, done.paths).then(filesChanged)),
    },
  });
}

export const spaceName = (path: string) => {
  const spaces = useData.getState().spaces;
  return spaces?.find((s) => s.path === path)?.name ?? path.slice(path.lastIndexOf("/") + 1);
};
