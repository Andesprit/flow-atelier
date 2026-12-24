import { toast } from "sonner";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { PHONE } from "@/hooks/useIsMobile";
import { ApiError, Unreachable } from "@/services/client";
import { api, computerUrl, reason, type Message } from "./api";
import { filesChanged, loadSpaces, loadWorkflows, placeOf, useData } from "./data";
import { isPicture, readPicture } from "./pictures";
import { closeView, EMPTY, panes, sameView, setView, split, useLayout, type Split, type View } from "./layout";
import { RUN, useWork } from "./store";
import type { Attached, ChangedFile, FolderAction, Harness, Level, Named, Session } from "./types";

/** The name of an answerer that is a workflow starts with this. One of another folder ends with `@` and that folder. */
export const WORKFLOW = "workflow:";
const partsOf = (harness = "") => /^workflow:([^@]*)(?:@(.+))?$/.exec(harness) ?? [];
export const workflowOf = (harness?: string): string | undefined => partsOf(harness)[1];
/** The folder that has a workflow, when it is not the one to run in. */
export const homeOf = (harness?: string): string | undefined => partsOf(harness)[2];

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
  /** A new flow works in a worktree of its own, unless its draft says otherwise. */
  apart: boolean;
  /** Show diffs with the old and new text side by side. */
  sideBySide: boolean;
  /** Show changes where only spaces differ. */
  whitespace: boolean;
}

export const usePrefs = create<Prefs>()(
  persist((): Prefs => ({ harness: null, level: "edits", picked: {}, apart: false, sideBySide: false, whitespace: true }), {
    name: "atelier.work.prefs", version: 1,
  }),
);

export interface Draft {
  text: string;
  images: { mime: string; data: string }[];
  attached?: Attached[];
  /** Flows chosen by name, as long as the text has them. */
  about?: Named[];
  /** A workflow's inputs beside the message. */
  inputs?: Record<string, string>;
  /** Whether a new flow gets a worktree of its own, when it is not as usual. */
  apart?: boolean;
  /** Sent without an answer from the server. It goes again as it was, unless the draft changes. */
  unsent?: { message: Message; now: boolean };
}
const NOTHING: Draft = { text: "", images: [] };

/** Take over what another tab of the browser writes to a store, so that neither undoes the other. */
function share(store: { persist: { getOptions: () => { name?: string }; rehydrate: () => unknown } }) {
  window.addEventListener("storage", ({ key }) => { if (key === store.persist.getOptions().name) void store.persist.rehydrate(); });
}

/** Messages being written, kept when a tab closes or the page reloads. */
export const useDrafts = create<{ drafts: Record<string, Draft> }>()(
  persist((): { drafts: Record<string, Draft> } => ({ drafts: {} }), {
    name: "atelier.work.drafts", version: 1,
    // Pictures are too large for the browser's store.
    partialize: ({ drafts }) => ({
      drafts: Object.fromEntries(
        Object.entries(drafts).map(([id, draft]) => [id, { ...draft, images: [], ...(draft.images.length ? { unsent: undefined } : {}) }]),
      ),
    }),
    merge: (stored, now) => ({
      drafts: Object.fromEntries(Object.entries((stored as typeof now | undefined)?.drafts ?? {}).map(([id, draft]) => {
        const { images = [], unsent, text } = now.drafts[id] ?? NOTHING;
        return [id, { ...draft, images, ...(images.length && text === draft.text ? { unsent } : {}) }];
      })),
    }),
  }),
);
share(useDrafts);

let pictures: Promise<IDBDatabase> | undefined;
/** Use the browser's larger store. A phone closes it for a page that is not in view. */
async function withPictures(use: (store: IDBObjectStore) => void) {
  pictures ??= new Promise<IDBDatabase>((done, fail) => {
    const asked = indexedDB.open("atelier.work", 1);
    asked.onupgradeneeded = () => asked.result.createObjectStore("pictures");
    asked.onsuccess = () => done(asked.result);
    asked.onerror = () => fail(asked.error);
  });
  use((await pictures).transaction("pictures", "readwrite").objectStore("pictures"));
}
/** The pictures are a help only: without them everything else goes on, such as in a private window. */
const keepPictures = (use: (store: IDBObjectStore) => void) => withPictures(use).catch(() => {
  pictures = undefined;
  return withPictures(use);
}).catch(() => { pictures = undefined; });

/** Their pictures: a phone throws away a page that is not in view. */
function rememberPictures() {
  void keepPictures((store) => {
    const read = store.openCursor();
    read.onsuccess = () => {
      const at = read.result;
      if (!at) return;
      const id = String(at.key);
      const draft = useDrafts.getState().drafts[id];
      if (!draft) at.delete();
      else if (!draft.images.length) useDrafts.setState((s) => ({ drafts: { ...s.drafts, [id]: { ...draft, images: at.value as Draft["images"] } } }));
      at.continue();
    };
  });
  useDrafts.subscribe(({ drafts }, { drafts: was }) => {
    if (drafts === was) return;
    for (const id of new Set([...Object.keys(was), ...Object.keys(drafts)])) {
      const { images } = drafts[id] ?? NOTHING;
      const before = was[id]?.images ?? NOTHING.images;
      if (images !== before && (images.length || before.length)) void keepPictures((store) => { images.length ? store.put(images, id) : store.delete(id); });
    }
  });
}
if ("indexedDB" in window) rememberPictures();

export const useDraft = (id: string): Draft => useDrafts((s) => s.drafts[id]) ?? NOTHING;

export function setDraft(id: string, change: Partial<Draft> | null) {
  useDrafts.setState(({ drafts }) => {
    const { [id]: was = NOTHING, ...rest } = drafts;
    return { drafts: change ? { ...rest, [id]: { ...was, unsent: undefined, ...change } } : rest };
  });
}

/** Put a message in the box to change it, before what is written there now. */
export function addDraft(id: string, draft: Partial<Draft>) {
  const was = useDrafts.getState().drafts[id] ?? NOTHING;
  setDraft(id, {
    text: [draft.text?.trimEnd(), was.text].filter(Boolean).join("\n\n"),
    images: [...(draft.images ?? []), ...was.images],
    attached: [...(draft.attached ?? []), ...(was.attached ?? [])],
    about: [...(draft.about ?? []), ...(was.about ?? [])],
    inputs: { ...was.inputs, ...draft.inputs },
  });
}

/** Take a message that was sent out of the draft, keeping what was written meanwhile. */
export function clearSent(id: string, sent: Draft): Draft | null {
  const { text, images, inputs, attached = [] } = useDrafts.getState().drafts[id] ?? NOTHING;
  const left = {
    // The next run most likely wants the same options.
    inputs,
    text: text.startsWith(sent.text) ? text.slice(sent.text.length).trimStart() : text,
    images: images.filter((image) => !sent.images.includes(image)),
    attached: attached.filter((file) => !sent.attached?.includes(file)),
  };
  const rest = left.text || left.images.length || left.attached.length || inputs ? left : null;
  setDraft(id, rest);
  return rest;
}

/** Send the message of a draft. Without a connection it waits in the box, and goes when there is one again. */
export async function deliver(id: string, message: Message, now = false): Promise<boolean> {
  const draft = useDrafts.getState().drafts[id] ?? NOTHING;
  const known = draft.unsent?.message.id;
  const unsent = { now, message: { ...message, id: known ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (one) => one.toString(16).padStart(2, "0")).join("") } };
  let stop = () => {};
  // A request on a dead connection can take minutes to fail.
  const lost = new Promise<never>((_, fail) => {
    stop = useWork.subscribe(({ link }) => { if (link === "lost") fail(new Unreachable()); });
  });
  try {
    if (useWork.getState().link === "lost") throw new Unreachable();
    await Promise.race([api.sendMessage(id, unsent.message, now), lost]);
  } catch (error) {
    // What was changed meanwhile is another message.
    const words = ({ text, images, attached, inputs }: Draft) => JSON.stringify([text, images.length, attached?.map((file) => file.id), inputs]);
    const same = words(useDrafts.getState().drafts[id] ?? NOTHING) === words(draft);
    if (!(error instanceof Unreachable)) toast.error(reason(error));
    else if (!same) toast.error("The connection was lost before your message was sent. It is still in its box.");
    if (same) setDraft(id, error instanceof Unreachable ? { unsent } : {});
    if (same && useWork.getState().link === "open") setTimeout(again, 3000);
    return false;
  } finally {
    stop();
  }
  clearSent(id, draft);
  return true;
}

/** Send what waited for the connection. */
function again() {
  if (useWork.getState().link !== "open") return;
  for (const [id, { unsent }] of Object.entries(useDrafts.getState().drafts)) if (unsent) void deliver(id, unsent.message, unsent.now);
}
useWork.subscribe(({ link }, was) => { if (link === "open" && was.link !== "open") again(); });

/** How a message names a flow. */
export const nameFlow = (title: string) => `@“${title.replace(/[“”]/g, "'")}”`;

interface Aside {
  at: number;
  draft: Draft;
  /** Its pictures as files, which take their place once the page was closed. */
  files?: Attached[];
}

/** Messages put aside to write later. */
export const useStash = create<{ stashed: Aside[] }>()(
  persist((): { stashed: Aside[] } => ({ stashed: [] }), {
    name: "atelier.work.stash", version: 1,
    partialize: ({ stashed }) => ({
      stashed: stashed.map(({ at, draft, files = [] }) => ({ at, draft: { ...draft, images: [], attached: [...(draft.attached ?? []), ...files] } })),
    }),
    merge: (stored, now) => ({
      stashed: ((stored as typeof now | undefined)?.stashed ?? []).map((one) =>
        now.stashed.find((own) => own.at === one.at && own.draft.images.length) ?? one),
    }),
  }),
);
share(useStash);

/** Put a message aside, to write another first. */
export function stash(id: string, { apart, unsent: _, ...draft }: Draft) {
  const at = Date.now();
  useStash.setState(({ stashed }) => ({ stashed: [{ at, draft }, ...stashed].slice(0, 50) }));
  setDraft(id, null);
  if (apart !== undefined) setDraft(id, { apart });  // That was chosen for the flow, not for the message.
  if (!draft.images.length) return;
  void act(Promise.all(draft.images.map(async ({ mime, data }, index) => {
    const bytes = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
    return api.attach(new File([bytes], `picture-${index + 1}.${mime.split("/")[1]}`, { type: mime }));
  })).then((files) => useStash.setState(({ stashed }) => ({ stashed: stashed.map((one) => (one.at === at ? { ...one, files } : one)) }))));
}

/** Go on with a message that was put aside, after what is written now. */
export function unstash(id: string, at: number) {
  const { stashed } = useStash.getState();
  const found = stashed.find((one) => one.at === at);
  if (!found) return;
  useStash.setState({ stashed: stashed.filter((one) => one !== found) });
  const was = useDrafts.getState().drafts[id] ?? NOTHING;
  setDraft(id, found.draft);
  addDraft(id, was);
}

let harnesses: Promise<Harness[]> | undefined;
/** The agents here. `again` asks for what is left of their plans now. */
export function loadAgents(again = false): Promise<Harness[]> {
  if (again) harnesses = undefined;
  harnesses ??= api.agents().catch((error) => {
    harnesses = undefined;
    throw error;
  });
  return harnesses;
}

export async function agentToUse(): Promise<string> {
  const known = await loadAgents();
  const usable = known.filter((h) => h.available);
  const last = usePrefs.getState().harness;
  const chosen =
    usable.find((h) => h.id === last) ?? usable[0];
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
export function know(session: Session) {
  useWork.setState((s) =>
    s.sessions.some((known) => known.id === session.id) ? s : { sessions: [...s.sessions, session] },
  );
}

type Where = "tab" | Split["dir"] | { pane: string };

/** Grows each time something is opened, so that a phone goes from the list to it. */
export const useOpened = create<{ times: number }>(() => ({ times: 0 }));

/** Show a view in its folder: in a tab, beside the pane in focus, or in one pane. */
export function open(space: string, view: View, where: Where = "tab") {
  place(space, view, where);
  useOpened.setState(({ times }) => ({ times: times + 1 }));
}

function place(space: string, view: View, where: Where) {
  const layout = useLayout.getState();
  // A phone shows one pane at a time, and a view that is open already needs no second pane.
  const shown = () => (layout.desks[space] ?? EMPTY).tabs.some((tab) => panes(tab.root).some((pane) => sameView(pane.view, view)));
  if (where === "tab" || shown() || (typeof where === "string" && window.matchMedia(PHONE).matches)) return layout.show(space, view);
  layout.setSpace(space);
  layout.edit(space, (desk) => {
    if (typeof where === "object") return setView(desk, where.pane, view);
    const tab = desk.tabs.find((t) => t.id === desk.active);
    return tab ? split(desk, tab.focus, where, view) : desk;
  });
  if (!useLayout.getState().desks[space]?.tabs.length) layout.show(space, view);
}

/** A flow of this folder that nothing was said in yet. It is as good as a new one, and its agent is ready. */
const unusedFlow = (space: string, workflow: string | null) => useWork.getState().sessions.find((s) =>
  s.kind === "agent" && s.space === space && s.title === "New flow" && !s.line && !s.parent && !s.archived && s.state === "idle"
  && (workflowOf(s.harness) ? s.harness : null) === workflow);

export async function openChat(space: string, where?: Where, again = !where) {
  const session = (again ? unusedFlow(space, null) : undefined) ?? (await newChat(space));
  if (session) open(space, { kind: "chat", ref: session.id }, where);
  return session;
}

/** Close a workflow's flow that was only looked at. An agent that is ready stays for the next message. */
export function dropUnused(chat?: Session) {
  if (!chat || !workflowOf(chat.harness) || useDrafts.getState().drafts[chat.id]) return;
  if (!Object.values(useLayout.getState().desks).some((desk) => desk.tabs.some((tab) => panes(tab.root).some(({ view }) => view.kind === "chat" && view.ref === chat.id)))) void closeSession(chat);
}

/** Choose a workflow to run in a folder. */
export const chooseWorkflow = (space: string, where?: Where) => open(space, { kind: "workflow", ref: "" }, where);

/** Take a flow that has not begun, with what is written for it, to another folder. */
export async function startIn(space: string, chat: Session) {
  const moved = await newChat(space, undefined, workflowOf(chat.harness) ? await sameWorkflow(chat, space) : chat.harness);
  if (!moved) return;
  const draft = useDrafts.getState().drafts[chat.id];
  if (draft) setDraft(moved.id, draft);
  await closeSession(chat);
  open(space, { kind: "chat", ref: moved.id });
}

/** How another folder names the workflow that a flow runs. */
async function sameWorkflow({ space, harness }: Session, there: string): Promise<string> {
  const name = workflowOf(harness)!, home = homeOf(harness) ?? space;
  const { spaces } = useData.getState();
  const known = (at: string) => useData.getState().workflows[at]?.find((one) => one.name === name);
  if (home === there || known(home)?.source === "global") return WORKFLOW + name;
  // A worktree has the workflows of its project, as they are on its branch.
  if (placeOf(spaces, home)?.space === placeOf(spaces, there)?.space) {
    await loadWorkflows(there).catch(() => {});
    if (known(there)) return WORKFLOW + name;
  }
  return `${WORKFLOW}${name}@${home}`;
}

export async function openTerminal(space: string, where?: Where) {
  const session = await act(api.newTerminal(space));
  if (!session) return;
  know(session);
  open(space, { kind: "terminal", ref: session.id }, where);
}

/** Run one of the folder's saved commands in a terminal with its name. */
export async function runAction(space: string, { name, command }: FolderAction) {
  // A second run takes the place of the first, once that is over.
  const before = useWork.getState().sessions.find((s) =>
    s.kind === "terminal" && s.space === space && s.title === name && (s.state === "idle" || s.state === "ended") && !s.program);
  const session = await act(api.newTerminal(space, command).then((made) => api.renameTerminal(made.id, name)));
  if (!session) return;
  know(session);
  open(space, { kind: "terminal", ref: session.id });
  if (before) await closeSession(before);
}

/** Open a new chat with the same conversation, up to one of its items. */
export async function copyChat(space: string, id: string, until?: string, draft?: Partial<Draft>) {
  const session = await act(api.copyChat(id, until));
  if (!session) return;
  know(session);
  if (draft) setDraft(session.id, draft);
  open(space, { kind: "chat", ref: session.id });
}

/** Ask something beside a flow: a copy of it that belongs to it, while it goes on. */
export async function sideFlow(space: string, id: string, message?: Message): Promise<Session | undefined> {
  const session = await act(api.copyChat(id, undefined, true));
  if (!session) return;
  know(session);
  open(space, { kind: "chat", ref: session.id }, "row");
  return !message || (await act(api.sendMessage(session.id, message).then(() => true))) ? session : undefined;
}

let stamp = 0;
export const openFile = (space: string, path: string, line?: number) =>
  open(space, { kind: "file", ref: path, line, stamp: (stamp += 1) });

/** An agent names files from its folder, or by their whole path. */
export function openNamed(space: string, path: string, line?: number) {
  openFile(space, path.startsWith(`${space}/`) ? path.slice(space.length + 1) : path.replace(/^\.\//, ""), line);
}

/** Open a page of another computer, which gets no hold on this one. */
export const openComputer = (id: string, flow?: string) => void window.open(computerUrl(id, flow), "_blank", "noopener");

/** The file of a folder's own workflow. */
export const recipeOf = (name: string) => `.atelier/conduits/${name}/conduit.yaml`;

/** Open a chat that a workflow answers. It is in the folder, or in its `home`. */
export async function openWorkflow(space: string, name: string, where?: Where, home = space) {
  const harness = WORKFLOW + name + (home === space ? "" : `@${home}`);
  const session = unusedFlow(space, harness) ?? (await newChat(space, undefined, harness));
  if (session) open(space, { kind: "chat", ref: session.id }, where);
}

/** Open a chat that begins with a run, to ask an agent about it or to run it again. */
export async function chatAboutRun(space: string, flow: string, draft: Partial<Draft>, where: Where, workflow?: string) {
  const session = await act((async () => {
    const harness = workflow ? WORKFLOW + workflow : await agentToUse();
    const { level, picked } = usePrefs.getState();
    return api.chatAboutRun(flow, { space, harness, level, picked: Object.entries(picked[harness] ?? {}) });
  })());
  if (!session) return;
  know(session);
  setDraft(session.id, draft);
  open(space, { kind: "chat", ref: session.id }, where);
}

export const viewOf = ({ kind, id }: Pick<Session, "kind" | "id">): View =>
  kind === "run" ? { kind, ref: id.slice(RUN.length) } : { kind: kind === "agent" ? "chat" : "terminal", ref: id };

/** The folder whose new place is being asked for. */
export const useLost = create<{ path: string | null }>(() => ({ path: null }));
export const askWhere = (path: string) => useLost.setState({ path });

/** Go on with what was in a folder in the place where it is now. */
export async function foundSpace(path: string, now: string) {
  const found = await act(api.foundSpace(path, now));
  if (!found) return false;
  await loadSpaces();
  useLayout.getState().setSpace(found.path);
  return true;
}

/** Take a folder that is not there any more off the list, and put its flows in the archive. */
export async function dropLost(path: string, flows: Session[]) {
  await act(api.removeSpace(path));
  await archive(flows, true);
  await loadSpaces();
}

/** Show a session. One whose worktree was deleted gets it back first. */
export async function showSession(session: Session, where?: Where) {
  if (session.was) {
    const back = act(api.bringFolder(session.id).then(loadSpaces).then(() => true));
    toast.promise(back, { loading: "Its worktree was deleted. Making it again…" });
    if (!(await back)) return;
  }
  // Such as a worktree that an agent just made.
  if (!placeOf(useData.getState().spaces, session.space)) await loadSpaces();
  if (useData.getState().lost.some((folder) => folder.path === session.space)) return askWhere(session.space);
  open(session.space, viewOf(session), where);
}

/** Let the agent begin anew, with the skills and settings it finds then. The conversation stays. */
export async function restart(flow: string) {
  if (await act(api.restart(flow).then(() => true))) toast("The agent starts again with your next message");
}

/** Go on with a flow in another folder, or in a new worktree. */
export async function moveFlow(session: Session, space: string | null, files: boolean) {
  const work = act(api.moveChat(session.id, space, files));
  toast.promise(work, { loading: "Moving the flow…" });
  const moved = await work;
  if (!moved) return;
  await loadSpaces();
  filesChanged();
  useLayout.getState().edit(session.space, (desk) => closeView(desk, (view) => sameView(view, viewOf(session))));
  open(moved.space, viewOf(moved));
}

export async function rename(session: Session, title: string) {
  await act<unknown>(
    session.kind === "agent" ? api.changeChat(session.id, { title })
      : session.kind === "run" ? api.changeRun(session.id.slice(RUN.length), { title })
      : api.renameTerminal(session.id, title),
  );
}

/** Delete flows, and the worktrees that only they and their subflows used when asked. */
export async function deleteFlows(sessions: Session[], worktrees = false) {
  // One after the other: two may use the same worktree, and the last of them takes it away.
  for (const session of sessions) await closeSession(session, worktrees);
  if (!worktrees) return;
  await loadSpaces();
  const { space, setSpace } = useLayout.getState();
  const { spaces } = useData.getState();
  // The folder that was shown may be gone.
  if (space && spaces?.length && !placeOf(spaces, space)) setSpace(spaces[0].path);
}

const MERGE = (source: string, why: string) => `Bring the work of the git worktree ${source} into this folder. Git cannot do it alone: ${why}

The work is all that the worktree has and the commit it started from does not: its own commits, the changes that are not committed, and its new files. Put it in the files here. Where both sides changed the same lines, keep what each of them wanted, and tell me what you chose. Change nothing in the worktree, and do not commit.`;

/** When the work of a worktree was last brought home from this device. */
export const useBrought = create<Record<string, number | undefined>>()(persist(() => ({}), { name: "atelier.work.brought", version: 1 }));

/** Put the work of a worktree in the files of another folder, with a way back. */
export async function bring(space: string, source: string) {
  const done = await api.bring(space, source).catch((error) => {
    const clash = error instanceof ApiError && error.status === 409;
    toast.error(reason(error), !clash ? {} : {
      duration: Infinity, closeButton: true,
      action: { label: "Let an agent do it", onClick: () => void tellAgent(space, MERGE(source, reason(error)), "new") },
    });
  });
  if (!done) return;
  filesChanged();
  useBrought.setState({ [source]: Date.now() / 1000 });
  if (!done.paths.length) return void toast(`${spaceName(space)} has all of it already`);
  toast(`Brought ${done.paths.length} file${done.paths.length === 1 ? "" : "s"} to ${spaceName(space)}. Nothing is committed yet.`, {
    duration: 15_000,
    action: { label: "Undo", onClick: () => void act(api.restore(space, "", done.snapshot, done.paths).then(() => {
      filesChanged();
      useBrought.setState({ [source]: undefined });
    })) },
  });
}

/** Close a session for good, and the panes that show it. */
export async function closeSession(session: Session, worktrees = false) {
  const done = await act(
    (session.kind === "agent" ? api.deleteChat(session.id, worktrees)
      : session.kind === "run" ? api.deleteRun(session.id.slice(RUN.length))
      : api.closeTerminal(session.id)).then(() => true),
  );
  if (!done) return;
  setDraft(session.id, null);
  forget(session);
}

const put = (session: Session, change: { archived?: boolean; pinned?: boolean }) =>
  act((session.kind === "run" ? api.changeRun(session.id.slice(RUN.length), change) : api.changeChat(session.id, change)).then(() => true));

export async function archive(sessions: Session[], archived: boolean) {
  const done = await Promise.all(sessions.map((session) => put(session, { archived })));
  const gone = sessions.filter((_, index) => done[index]);
  if (!archived || !gone.length) return;
  gone.forEach(forget);
  toast(gone.length === 1 ? `“${gone[0].title}” is in the archive` : `${gone.length} flows are in the archive`,
    { action: { label: "Undo", onClick: () => gone.forEach((session) => void put(session, { archived: false })) } });
}

/** Take a flow out of the list until a time. `said` tells the person when. */
export async function snooze(session: Session, until: number, said: string) {
  if (!(await act(api.changeChat(session.id, { snoozed: until })))) return;
  forget(session);
  toast(`“${session.title}” is snoozed ${said}`, { action: { label: "Undo", onClick: () => void wake(session) } });
}

/** Bring a flow back that was snoozed. */
export const wake = (session: Session) => act(api.changeChat(session.id, { snoozed: 0 }));

/** Keep a flow at the top of the list. */
export const pin = (session: Session, pinned: boolean) => put(session, { pinned });

function forget(session: Session) {
  useLayout.getState().edit(session.space, (desk) => closeView(desk, (view) => sameView(view, viewOf(session))));
}

/** The chat that a comment or an error should go to. */
export function chatFor(space: string): Session | undefined {
  const { sessions } = useWork.getState();
  const chats = sessions
    .filter((s) => s.kind === "agent" && s.space === space && !s.archived && !workflowOf(s.harness))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const last = useLayout.getState().desks[space]?.chat;
  return chats.find((s) => s.id === last) ?? chats[0];
}

/** How a comment on a line stands in the message that is being written. */
const COMMENT = /^@(.+) line (\d+): ([^]*?)\n> ?(.*)$/gm;

/** Put a comment on a line of a diff in the message for the agent, without going there. */
export async function commentOn(space: string, path: string, line: number, code: string, text: string, to?: Session) {
  const chat = useWork.getState().sessions.find((s) => s.id === to?.id) ?? chatFor(space) ?? (await newChat(space));
  if (chat) addTo(chat, `@${path} line ${line}: ${text}\n> ${code.trim()}`, null);
}

/** The comments that were not sent yet, each with the flow it is for. */
export const commentsIn = (drafts: Record<string, Draft>) => Object.entries(drafts).flatMap(([flow, { text }]) =>
  [...text.matchAll(COMMENT)].map(([, path, line, said, code]) => ({ flow, path, line: Number(line), said, code })));

/** Add text to the message being written to an agent, and show that chat. A `new` one opens beside the pane in focus. */
export async function tellAgent(space: string, text: string, to: "latest" | "new" | Session = "latest") {
  const known = typeof to === "object" ? useWork.getState().sessions.find((s) => s.id === to.id) : undefined;
  const chat = known ?? (to === "new" ? undefined : chatFor(space)) ?? (await newChat(space));
  if (chat) addTo(chat, text, to === "new" ? "row" : "tab");
}

/** How many files are on their way to the message of each flow. */
export const useAttaching = create<Record<string, number>>(() => ({}));

/** Put a file with the message being written in a flow. An agent that `sees` gets a picture as it is, and reads anything else. */
export async function attach(flow: string, file: File, sees: boolean) {
  const count = (by: number) => useAttaching.setState((now) => ({ [flow]: (now[flow] ?? 0) + by }));
  count(1);
  const read = sees && isPicture(file) ? await act(readPicture(file)) : undefined;
  const kept = read ? undefined : await act(api.attach(file));
  const now = useDrafts.getState().drafts[flow];
  if (read) setDraft(flow, { images: [...(now?.images ?? []), read] });
  if (kept) setDraft(flow, { attached: [...(now?.attached ?? []), { id: kept.id, name: kept.name }] });
  count(-1);
}

/** Add text to the message being written in a flow, and show it, unless there is no `where`. */
export function addTo(session: Session, text: string, where: Where | null = "tab") {
  const was = useDrafts.getState().drafts[session.id]?.text ?? "";
  setDraft(session.id, { text: was.trim() ? `${was.trimEnd()}\n\n${text}` : text });
  if (where) open(session.space, viewOf(session), where);
}

export async function addSpace(path: string, name?: string) {
  const added = await act(api.addSpace(path, name));
  if (!added) return false;
  await loadSpaces();
  // A folder without flows opens with one that is ready to write in.
  if (useWork.getState().sessions.some((s) => s.space === added.path && !s.archived)) useLayout.getState().setSpace(added.path);
  else await openChat(added.path);
  return true;
}

/** Start a flow that is about no project, or do something else in a folder made for that. */
export async function openLoose(go: (path: string) => unknown = openChat) {
  const added = await act(api.noProject());
  if (!added) return;
  await loadSpaces();
  await go(added.path);
}

export async function removeWorktree(space: string, path: string, force = false): Promise<void> {
  const done = await act(api.removeWorktree(space, path, force).then(() => true));
  if (!done) return;
  if (useLayout.getState().space === path) useLayout.getState().setSpace(space);
  await loadSpaces();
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
