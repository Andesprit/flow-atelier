import { create } from "zustand";
import { BASE_URL, getApiToken } from "@/config/env";
import { toCamelCase } from "@/services/transforms";
import { api } from "./api";
import { last } from "./last";
import type { ChatDetail, Computer, Item, Planned, RunDetail, Session } from "./types";

export interface Transcript<Detail = ChatDetail | RunDetail> {
  items: Item[];
  detail: Detail;
  /** For a chat, how many items come before these, and the last of them. */
  earlier?: number;
  before?: string | null;
}

/** How a run's conversation is told apart from a chat's. */
export const RUN = "run:";

interface WorkState {
  /** `refused` when another server on this computer has the workspace open. */
  link: "connecting" | "open" | "lost" | "refused";
  refusal: string;
  sessions: Session[];
  /** The server sent the list. Until then it is the one from last time. */
  listed: boolean;
  chats: Record<string, Transcript>;
  /** Chats and runs the server says do not exist. */
  gone: string[];
  /** Messages for a later time, the next one first. */
  plans: Planned[];
  computers: Computer[];
}

export type WorkMessage =
  | { type: "sessions"; sessions: Session[] }
  | { type: "session"; session: Session }
  | { type: "gone" | "unlisted"; session: string }
  | { type: "items"; session: string; items: Item[]; detail: ChatDetail | RunDetail; earlier?: number; before?: string | null }
  | { type: "earlier"; session: string; to: string; items: Item[]; earlier: number; before: string | null }
  | { type: "item"; session: string; item: Item }
  | { type: "append"; session: string; item: string; text: string }
  | { type: "detail"; session: string; detail: ChatDetail | RunDetail }
  | { type: "later"; plans: Planned[] }
  | { type: "computers"; computers: Computer[] }
  | { type: "refused"; message: string };

/** Apply one server message. Only what changed gets a new identity, so the rest does not redraw. */
export function apply(state: WorkState, message: WorkMessage): WorkState {
  switch (message.type) {
    case "sessions":
      return { ...state, sessions: message.sessions, listed: true };
    case "session": {
      const index = state.sessions.findIndex((s) => s.id === message.session.id);
      const sessions = [...state.sessions];
      if (index < 0) sessions.push(message.session);
      else sessions[index] = message.session;
      return { ...state, sessions };
    }
    case "unlisted":
      return { ...state, sessions: state.sessions.filter((s) => s.id !== message.session) };
    case "gone": {
      const { [message.session]: _, ...chats } = state.chats;
      return {
        ...state, chats, sessions: state.sessions.filter((s) => s.id !== message.session),
        gone: [...state.gone, message.session],
      };
    }
    case "later":
      return { ...state, plans: message.plans };
    case "computers":
      return { ...state, computers: message.computers };
    case "refused":
      return { ...state, link: "refused", refusal: message.message };
    case "items":
      return {
        ...state,
        chats: {
          ...state.chats,
          [message.session]: { items: message.items, detail: message.detail, earlier: message.earlier, before: message.before },
        },
        gone: state.gone.filter((id) => id !== message.session),
      };
    default: {
      const chat = state.chats[message.session];
      if (!chat) return state;
      return { ...state, chats: { ...state.chats, [message.session]: change(chat, message) } };
    }
  }
}

function change(
  chat: Transcript,
  message: Extract<WorkMessage, { type: "item" | "append" | "detail" | "earlier" }>,
): Transcript {
  if (message.type === "detail") return { ...chat, detail: message.detail };
  if (message.type === "earlier") {
    // An answer that came twice, or after the flow changed, does not fit any more.
    if (chat.items[0]?.id !== message.to) return chat;
    return { ...chat, items: [...message.items, ...chat.items], earlier: message.earlier, before: message.before };
  }
  const id = message.type === "item" ? message.item.id : message.item;
  // The item that changes is nearly always one of the last.
  let index = chat.items.length - 1;
  while (index >= 0 && chat.items[index].id !== id) index -= 1;
  const items = [...chat.items];
  if (message.type === "item") {
    if (index < 0) items.push(message.item);
    else items[index] = message.item;
  } else if (index >= 0) {
    const item = items[index];
    items[index] = { ...item, text: ("text" in item ? item.text ?? "" : "") + message.text } as Item;
  }
  return { ...chat, items };
}

export const useWork = create<WorkState>(() => ({
  link: "connecting",
  refusal: "",
  sessions: last.sessions,
  listed: false,
  chats: {},
  gone: [],
  plans: [],
  computers: [],
}));

export function socketUrl(path: string): string {
  const token = getApiToken();
  return (
    BASE_URL.replace(/^http/, "ws") + path + (token ? `?token=${encodeURIComponent(token)}` : "")
  );
}

let socket: WebSocket | null = null;
let pages = 0;
let retry = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let pulse: ReturnType<typeof setTimeout> | undefined;
let beat: ReturnType<typeof setInterval> | undefined;
let heard = 0;
/** After this long without a word it is asked whether it is still there. */
const SILENCE = 10_000;
const watched = new Map<string, number>();

function open() {
  clearTimeout(timer);
  const next = new WebSocket(socketUrl("/ws/work"));
  socket = next;
  next.onopen = () => {
    retry = 0;
    useWork.setState({ link: "open" });
    asked.clear();
    // What was read before stays on the page.
    for (const id of watched.keys()) tell("watch", id, useWork.getState().chats[id]?.items[0]?.id);
  };
  next.onmessage = (event) => {
    clearTimeout(pulse);
    heard = Date.now();
    const message = toCamelCase<WorkMessage | { type: "pong" }>(JSON.parse(event.data as string));
    if (message.type === "pong") return;
    useWork.setState((state) => apply(state, message));
  };
  next.onclose = () => {
    if (socket !== next) return;
    socket = null;
    if (!pages) return;
    const refused = useWork.getState().link === "refused";
    if (!refused) useWork.setState({ link: "lost" });
    retry = Math.min(retry + 1, 5);
    timer = setTimeout(open, refused ? 5000 : 400 * retry);
  };
}

/** A phone that slept or changed networks may hold a connection that is dead and still looks open. */
function wake(patience = 3000) {
  if (document.hidden || !pages || socket?.readyState === WebSocket.CONNECTING) return;
  const tried = socket;
  if (tried?.readyState !== WebSocket.OPEN) return open();
  tried.send(JSON.stringify({ type: "ping" }));
  clearTimeout(pulse);
  pulse = setTimeout(() => {
    if (socket !== tried) return;
    useWork.setState({ link: "lost" });
    open();
    tried.close();
  }, patience);
}
const woken = () => wake();

function tell(type: "watch" | "unwatch" | "seen" | "writes" | "more", session: string, from?: string, to?: string) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, session, from, to }));
}

const asked = new Map<string, string>();

/** Ask for what comes before the part of a transcript that is here, or for all of it back `to` an item. */
export function more(session: string, to?: string) {
  const first = useWork.getState().chats[session]?.items[0]?.id;
  if (!first || asked.get(session) === first) return;
  asked.set(session, first);
  tell("more", session, first, to);
}

/** An item with all it holds, asked for when it is first needed. */
export async function whole<T extends Item>(session: string, item: T): Promise<T> {
  if (!item.held) return item;
  const full = await api.item(session, item.id) as T;
  useWork.setState((state) => apply(state, { type: "item", session, item: full }));
  return full;
}

/** Keep the workspace connection open while a page uses it. */
export function connect(): () => void {
  pages += 1;
  if (!socket) open();
  document.addEventListener("visibilitychange", woken);
  window.addEventListener("online", woken);
  clearInterval(beat);
  beat = setInterval(() => { if (Date.now() - heard >= SILENCE && socket?.readyState === WebSocket.OPEN) wake(6000); }, SILENCE);
  return () => {
    pages -= 1;
    if (pages) return;
    document.removeEventListener("visibilitychange", woken);
    window.removeEventListener("online", woken);
    clearInterval(beat);
    clearTimeout(pulse);
    clearTimeout(timer);
    const last = socket;
    socket = null;
    last?.close();
  };
}

/** Follow one chat's or run's transcript while something shows it. */
export function watch(id: string): () => void {
  watched.set(id, (watched.get(id) ?? 0) + 1);
  if (watched.get(id) === 1) tell("watch", id);
  return () => {
    const left = (watched.get(id) ?? 1) - 1;
    if (left) {
      watched.set(id, left);
      return;
    }
    watched.delete(id);
    asked.delete(id);
    tell("unwatch", id);
    useWork.setState((state) => {
      const { [id]: _, ...chats } = state.chats;
      return { chats };
    });
  };
}

/** The flow a subflow belongs to in the end, or the flow itself. */
export function mainFlow(id: string): Session | undefined {
  const { sessions } = useWork.getState();
  const one = sessions.find((s) => s.id === id);
  return (one?.parent && mainFlow(one.parent)) || one;
}

export const markSeen = (id: string) => tell("seen", id);

/** The person begins to write, so the agent can start before the message is there. */
export const markWriting = (id: string) => tell("writes", id);
