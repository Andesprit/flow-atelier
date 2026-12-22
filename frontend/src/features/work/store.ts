import { create } from "zustand";
import { BASE_URL, getApiToken } from "@/config/env";
import { toCamelCase } from "@/services/transforms";
import type { ChatDetail, Item, RunDetail, Session } from "./types";

export interface Transcript<Detail = ChatDetail | RunDetail> {
  items: Item[];
  detail: Detail;
}

/** How a run's conversation is told apart from a chat's. */
export const RUN = "run:";

interface WorkState {
  /** `refused` when another server on this computer has the workspace open. */
  link: "connecting" | "open" | "lost" | "refused";
  refusal: string;
  sessions: Session[];
  chats: Record<string, Transcript>;
  /** Chats and runs the server says do not exist. */
  gone: string[];
}

export type WorkMessage =
  | { type: "sessions"; sessions: Session[] }
  | { type: "session"; session: Session }
  | { type: "gone"; session: string }
  | { type: "items"; session: string; items: Item[]; detail: ChatDetail | RunDetail }
  | { type: "item"; session: string; item: Item }
  | { type: "append"; session: string; item: string; text: string }
  | { type: "detail"; session: string; detail: ChatDetail | RunDetail }
  | { type: "refused"; message: string };

/** Apply one server message. Only what changed gets a new identity, so the rest does not redraw. */
export function apply(state: WorkState, message: WorkMessage): WorkState {
  switch (message.type) {
    case "sessions":
      return { ...state, sessions: message.sessions };
    case "session": {
      const index = state.sessions.findIndex((s) => s.id === message.session.id);
      const sessions = [...state.sessions];
      if (index < 0) sessions.push(message.session);
      else sessions[index] = message.session;
      return { ...state, sessions };
    }
    case "gone": {
      const { [message.session]: _, ...chats } = state.chats;
      return {
        ...state, chats, sessions: state.sessions.filter((s) => s.id !== message.session),
        gone: [...state.gone, message.session],
      };
    }
    case "refused":
      return { ...state, link: "refused", refusal: message.message };
    case "items":
      return {
        ...state,
        chats: { ...state.chats, [message.session]: { items: message.items, detail: message.detail } },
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
  message: Extract<WorkMessage, { type: "item" | "append" | "detail" }>,
): Transcript {
  if (message.type === "detail") return { ...chat, detail: message.detail };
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
  sessions: [],
  chats: {},
  gone: [],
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
const watched = new Map<string, number>();

function open() {
  clearTimeout(timer);
  const next = new WebSocket(socketUrl("/ws/work"));
  socket = next;
  next.onopen = () => {
    retry = 0;
    useWork.setState({ link: "open" });
    for (const id of watched.keys()) next.send(JSON.stringify({ type: "watch", session: id }));
  };
  next.onmessage = (event) => {
    clearTimeout(pulse);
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
function wake() {
  if (document.hidden || !pages || socket?.readyState === WebSocket.CONNECTING) return;
  const asked = socket;
  if (asked?.readyState !== WebSocket.OPEN) return open();
  asked.send(JSON.stringify({ type: "ping" }));
  clearTimeout(pulse);
  pulse = setTimeout(() => {
    if (socket !== asked) return;
    useWork.setState({ link: "lost" });
    open();
    asked.close();
  }, 3000);
}

function tell(type: "watch" | "unwatch" | "seen", session: string) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, session }));
}

/** Keep the workspace connection open while a page uses it. */
export function connect(): () => void {
  pages += 1;
  if (!socket) open();
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  return () => {
    pages -= 1;
    if (pages) return;
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", wake);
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
    tell("unwatch", id);
    useWork.setState((state) => {
      const { [id]: _, ...chats } = state.chats;
      return { chats };
    });
  };
}

export const markSeen = (id: string) => tell("seen", id);
