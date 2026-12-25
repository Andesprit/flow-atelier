import { useState } from "react";
import { LogIn, Play, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { act, addDraft, know, open, type Draft } from "./actions";
import { api } from "./api";
import { CONTINUE } from "./Later";
import { whole } from "./store";
import type { Item, NoticeItem, UserItem } from "./types";

const link = "mr-4 mt-1.5 inline-flex items-center gap-1.5 rounded-sm text-primary hover:underline disabled:opacity-60 pointer-coarse:min-h-11";

export const again = ({ text, images, attached, inputs, about }: UserItem): Draft => ({ text, images, attached, inputs, about });

/** The message to which an agent did nothing at all, so that sending it again loses nothing. */
export function unheard(items: Item[]): UserItem | undefined {
  const at = items.map((item) => item.kind).lastIndexOf("user");
  const rest = items.slice(at + 1);
  const failed = rest.some((item) => item.kind === "turn_end" && item.reason === "failed");
  return at >= 0 && failed && !(items[at] as UserItem).flows && rest.every((item) => item.kind === "notice" || item.kind === "turn_end" || (item.kind === "form" && item.url))
    ? items[at] as UserItem : undefined;
}

/** Send a message again in its own place. */
async function sendAgain(chat: string, item: UserItem) {
  const full = await act(whole(chat, item));
  if (!full || !(await act(api.cutChat(chat, item.id, false)))) return;
  const { text, files, images, attached, inputs, about } = full;
  const message = { text, files, images, attached, inputs, about: about?.map((flow) => flow.id) };
  if (!(await act(api.sendMessage(chat, message).then(() => true)))) addDraft(chat, again(full));
}

/** Put a workflow's inputs back in its form, where the person reads what it may do now. */
async function openForm(chat: string, item: UserItem) {
  const full = await act(whole(chat, item));
  if (full && (await act(api.cutChat(chat, item.id, false)))) addDraft(chat, again(full));
}

async function signIn(space: string, chat: string, way: string) {
  const done = await act(api.signIn(chat, way));
  if (!done) return;
  if (!done.terminal) return void toast("Signing in. When a page opens, it is on the computer that Atelier runs on.");
  know(done.terminal);
  open(space, { kind: "terminal", ref: done.terminal.id }, "row");
}

/** What the person can do about a message that failed: sign in to the agent, and send it again or go on. */
export function Retry({ notice, message, chat, space, stopped, workflow }: {
  notice: NoticeItem; message?: UserItem; chat: string; space: string; workflow?: boolean;
  /** The turn ended before the agent was ready. */
  stopped: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const go = async (work: Promise<unknown>) => {
    setBusy(true);
    await work;
    setBusy(false);
  };
  return (
    <span className="block">
      {notice.ways?.map((way) => (
        <button key={way.id} type="button" className={link} title={way.about || undefined} onClick={() => void signIn(space, chat, way.id)}>
          <LogIn className="size-3.5" /> Sign in: {way.name}
        </button>
      ))}
      {message && (
        <button type="button" className={link} disabled={busy} onClick={() => void go(workflow ? openForm(chat, message) : sendAgain(chat, message))}>
          <RotateCw className="size-3.5" /> {workflow ? "Go back to its form" : "Send the message again"}
        </button>
      )}
      {!message && stopped && notice.resets === undefined && (
        <button type="button" className={link} disabled={busy} onClick={() => void go(act(api.sendMessage(chat, { text: CONTINUE })))}>
          <Play className="size-3.5" /> Continue
        </button>
      )}
    </span>
  );
}
