import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import {
  Archive, ArrowUp, Bot, ChevronDown, CircleDot, CornerDownRight, FileText, FolderGit2, Folder, GitPullRequest, ListPlus,
  MessageSquare, Paperclip, PencilLine, Play, SendHorizontal, SlidersHorizontal, Square, Workflow, X, Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLayer } from "@/hooks/useLayer";
import { cn } from "@/lib/cn";
import {
  act, addDraft, attach, clearSent, closeSession, deliver, loadAgents, nameFlow, newChat, open, openChat, openFile, recipeOf, setDraft, sideFlow, spaceName, stash, unstash, useDraft,
  homeOf, useAttaching, usePrefs, useStash, WORKFLOW, workflowOf,
} from "./actions";
import { api, type Message } from "./api";
import { nextWaiting } from "./attention";
import { loadFiles, loadSpaces, placeOf, useData, useFiles, useIssues, useWorkflows } from "./data";
import { best, score } from "./fuzzy";
import { LaterMenu } from "./Later";
import { focusedPane } from "./layout";
import { markWriting, useWork } from "./store";
import { AttachedFile } from "./Shown";
import { Others, type Other } from "./Tries";
import type { AgentOption, ChatDetail, Harness, Level, Named, UserItem, WorkflowInfo } from "./types";
import { ago, fileName, folderOf, IconButton, isMac, isTouch, keys, Menu, useStray, type MenuItem } from "./ui";
import { Meter, short } from "./Meter";
import { Effects, EffectsMenu, Fields, missing, useReview } from "./WorkflowForm";

export const LEVEL_NAMES: Record<Level, { name: string; hint: string }> = {
  plan: { name: "Plan only", hint: "Reads and proposes. Changes nothing." },
  ask: { name: "Ask first", hint: "Asks before each edit and command." },
  edits: { name: "Edit files", hint: "Edits on its own. Asks before other steps." },
  full: { name: "Full access", hint: "Does everything without asking." },
};

const picker =
  "inline-flex h-7 min-w-0 max-w-48 items-center gap-1 rounded-sm px-1.5 text-label text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 pointer-coarse:h-10 [&_svg]:size-3 [&_svg]:shrink-0";

/** Longer text than this is easier to read, for people and agents, as a file. */
const LONG_PASTE = 32_000;

type Mention = { kind: "file" | "issue" | "command"; query: string; from: number };
/** The word being typed at the caret, when it asks for a list: `@file`, `#issue` or `/command`. */
export function mentionAt(text: string, caret: number): Mention | null {
  const before = text.slice(0, caret);
  const command = /^\/(\S*)$/.exec(before);
  if (command) return { kind: "command", query: command[1], from: 0 };
  const named = /(?:^|\s)([@#])([^\s@#]*)$/.exec(before);
  return named ? { kind: named[1] === "@" ? "file" : "issue", query: named[2], from: caret - named[2].length - 1 } : null;
}

interface Choice {
  value: string;
  name: string;
  hint: string;
  icon?: ReactNode;
  /** Choosing it hands the flow to this workflow. */
  workflow?: string;
  /** It names this flow. */
  flow?: Named;
}

/** What a message starts with when it is a question beside the flow. */
/** Ends the turn. It stands where the button to send was. */
function Stop({ flow, stopping }: { flow: string; stopping?: boolean }) {
  const stray = useStray();
  const [asked, setAsked] = useState(false);
  const off = asked || stopping;
  return (
    <button type="button" aria-label={off ? "Stopping" : "Stop the agent"} title={off ? "Stopping" : "Stop the agent"} disabled={off}
      onClick={() => { if (!stray()) { setAsked(true); void act(api.stop(flow)).then(() => setAsked(false)); } }}
      className="inline-flex size-8 items-center justify-center rounded-sm bg-foreground text-background hover:brightness-90 disabled:opacity-40 pointer-coarse:size-11">
      <Square className="size-3 fill-current" />
    </button>
  );
}

const SIDE = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/;

/** Go on with a list on the next line, or end the list when its last item is empty. */
function nextItem(box: HTMLTextAreaElement): boolean {
  const { value, selectionStart: at } = box;
  const from = value.lastIndexOf("\n", at - 1) + 1;
  const item = at === box.selectionEnd && /^(\s*)(?:([-*])|(\d+)([.)])) (\[[ x]\] )?(.*)$/.exec(value.slice(from, at));
  if (!item) return false;
  const [, indent, mark, count, dot, check, said] = item;
  // This way the browser can undo it.
  if (said.trim()) return document.execCommand("insertText", false, `\n${indent}${mark ?? `${+count + 1}${dot}`} ${check ? "[ ] " : ""}`);
  box.setSelectionRange(from, at);
  return document.execCommand("delete");
}

export function Composer({ chat, fresh, focused, visible }: {
  chat: ChatDetail;
  /** Nothing was sent yet, so where to work can still change. */
  fresh: boolean;
  focused: boolean;
  visible: boolean;
}) {
  const draft = useDraft(chat.id);
  const box = useRef<HTMLTextAreaElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const nextCaret = useRef<number | null>(null);
  const [picked, setPicked] = useState(0);
  const [closed, setClosed] = useState("");
  const [busy, setBusy] = useState(false);
  const isolated = usePrefs((s) => s.apart);
  const [others, setOthers] = useState<Other[]>([]);
  const [agents, setAgents] = useState<Harness[]>([]);
  useEffect(() => { loadAgents().then(setAgents, () => {}); }, []);
  const [chosen, setOptions] = useState<boolean>();
  const attaching = useAttaching((s) => s[chat.id] ?? 0);
  // On a phone the box is one line until it is used, so the answer has the room.
  const [used, setUsed] = useState(() => fresh || !isTouch());
  const place = placeOf(useData((s) => s.spaces), chat.space);
  const files = useFiles(chat.space)?.files;
  // One that starts in a worktree was put there on purpose.
  const canMove = !!place?.space.git && !place.worktree;
  const workflow = workflowOf(chat.harness);
  // What people choose once for their agents says nothing about where a workflow runs.
  const apart = (draft.apart ?? (isolated && !workflow)) && canMove;
  const working = chat.state === "working" || chat.state === "blocked";
  // Agents that write need a copy of the files each.
  const canAskMore = fresh && !workflow && !chat.parent && (!!place?.space.git || chat.level === "plan");
  const several = canAskMore && others.length > 0;

  const workflows = useWorkflows(chat.space);
  const home = homeOf(chat.harness) ?? chat.space;
  const known = useWorkflows(home);
  const info = known?.find((w) => w.name === workflow);
  const options = chosen ?? (fresh && (info?.inputs?.length ?? 0) <= 5);
  const read = useReview(chat);
  const wants = missing(info, draft);
  const wrong = workflow && (info ? info.error ?? read?.error : known && `${workflow} is not in ${home === chat.space ? "this folder" : spaceName(home)}.`);
  const writes = !workflow || !info || !!info.main;

  useEffect(() => {
    // A workflow may start with a field, or only have a button. A phone would open its keyboard over the answer.
    if (focused && (fresh || !isTouch())) card.current?.querySelector<HTMLElement>("textarea, [data-send]")?.focus({ preventScroll: true });
  }, [focused, chat.id, chat.harness, writes]); // eslint-disable-line react-hooks/exhaustive-deps

  // Grow with the text, up to a third of the screen.
  useLayoutEffect(() => {
    const area = box.current;
    if (!area) return;
    area.style.height = "auto";
    // Out of sight it has no height to measure.
    if (area.scrollHeight) area.style.height = `${Math.min(area.scrollHeight, window.innerHeight / 3)}px`;
    if (nextCaret.current !== null) {
      area.focus();
      area.setSelectionRange(nextCaret.current, nextCaret.current);
      setCaret(nextCaret.current);
      nextCaret.current = null;
    }
  }, [draft.text, used, focused]);

  const mention = mentionAt(draft.text, caret);
  const issues = useIssues(chat.space, mention?.kind === "issue" && !!place?.space.git);
  const choices = useMemo((): Choice[] => {
    if (!mention) return [];
    if (mention.kind === "command") {
      const usable = (workflows ?? []).filter((w) => !w.error && w.name !== workflow);
      return best<Choice>([
        ...(fresh || workflow ? [] : [{ value: "/side", name: "/side", hint: "Ask something beside this flow, while it goes on" }]),
        ...chat.commands.map((c) => ({ value: `/${c.name}`, name: `/${c.name}`, hint: c.description })),
        ...usable.map((w) => ({ value: "", name: `/${w.name}`, hint: `Workflow. ${w.description ?? ""}`, workflow: w.name })),
      ], mention.query, (c) => c.name, 40);
    }
    if (mention.kind === "issue") {
      return best(issues, mention.query, (one) => `${one.number} ${one.title}`, 30)
        .map((one) => ({ value: `#${one.number}`, name: `#${one.number}`, hint: one.title, icon: one.kind === "pr" ? <GitPullRequest /> : <CircleDot /> }));
    }
    const flows = workflow ? [] : useWork.getState().sessions
      .filter((s) => s.kind === "agent" && s.id !== chat.id && !s.archived && !!s.line)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const named = best(flows, mention.query, (s) => s.title, mention.query ? 6 : 3)
      .map((s) => ({ points: score(mention.query.toLowerCase(), s.title) - 0.5, choice: { value: nameFlow(s.title), name: s.title, hint: `Flow in ${spaceName(s.space)}, ${s.updatedAt ? ago(s.updatedAt) : ""}`, icon: <MessageSquare />, flow: { id: s.id, title: s.title } } }));
    const found = best(files ?? [], mention.query, (path) => path, 30)
      .map((path) => ({ points: score(mention.query.toLowerCase(), path), choice: { value: `@${path}`, name: fileName(path), hint: folderOf(path), icon: <FileText /> } }));
    // What fits best comes first. A file before a flow that fits as well.
    return [...named, ...found].sort((a, b) => (mention.query ? b.points - a.points : 0)).map(({ choice }) => choice);
  }, [mention?.kind, mention?.query, chat.commands, chat.id, files, issues, workflows, workflow, fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const listed = choices.length > 0 && closed !== draft.text;
  useLayer(listed && visible, () => setClosed(draft.text));
  useEffect(() => setPicked(0), [mention?.query]);

  function choose(index: number) {
    if (!mention || !choices[index]) return;
    if (choices[index].workflow) {
      setDraft(chat.id, { text: draft.text.slice(caret).trimStart() });
      return void act(api.changeChat(chat.id, { harness: WORKFLOW + choices[index].workflow }));
    }
    const value = `${choices[index].value} `;
    nextCaret.current = mention.from + value.length;
    const { flow } = choices[index];
    setDraft(chat.id, {
      text: draft.text.slice(0, mention.from) + value + draft.text.slice(caret),
      ...(flow ? { about: [...(draft.about ?? []), flow] } : {}),
    });
  }

  /** The message as it is written now. */
  function compose(): Message {
    const text = draft.text.trim();
    if (workflow) {
      const inputs = Object.fromEntries((info?.inputs ?? []).flatMap(({ name }) =>
        (name !== info?.main && draft.inputs?.[name]?.trim() ? [[name, draft.inputs[name]]] : [])));
      return { text: writes ? text : "", inputs, digest: read?.review?.digest, attached: draft.attached };
    }
    const known = new Set(files);
    const about = (draft.about ?? []).filter(({ title }) => text.includes(nameFlow(title))).map(({ id }) => id);
    return {
      text,
      images: draft.images,
      attached: draft.attached,
      about: about.length ? [...new Set(about)] : undefined,
      files: [...new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1].replace(/[.,;:)]+$/, "")).filter((f) => known.has(f)))],
    };
  }

  /** Leave this flow to work, and write the message of another one or see what waits. */
  async function goOn() {
    if (fresh) await openChat(chat.space, { pane: focusedPane(chat.space)?.id ?? "" });
    else nextWaiting();
  }

  /** `now` does not wait for the turn that goes on, and `leave` goes on with something else. */
  async function submit({ now = false, leave = false } = {}) {
    if (!ready || busy) return;
    recalled.current = 0;
    const message = compose();
    const { text } = message;
    setBusy(true);
    if (workflow && !(fresh && apart)) {
      await deliver(chat.id, message, now);
      return setBusy(false);
    }
    const aside = !fresh && SIDE.exec(text);
    if (aside) {
      const side = aside[1]?.trim() || message.images?.length || message.attached?.length ? { ...message, text: aside[1]?.trim() ?? "" } : undefined;
      if (await sideFlow(chat.space, chat.id, side)) clearSent(chat.id, draft);
    } else if (several) {
      const picked = chat.options.map((option): [string, string] => [option.id, option.current]);
      const all = [{ harness: chat.harness!, picked }, ...others.map(({ harness, picked }) => ({ harness, picked }))];
      if (await act(api.askSeveral(chat.id, message, all).then(() => true))) {
        clearSent(chat.id, draft);
        await loadSpaces();
      }
    } else if (fresh && apart && place) {
      const tree = await act(api.newWorktree(place.space.path, { task: text || workflow }));
      const harness = workflow && info?.source === "project" ? `${WORKFLOW}${workflow}@${home}` : chat.harness;
      if (tree && workflow) {
        // The same steps as the person read, in the new folder. Others are refused.
        const there = await act(api.reviewWorkflow(tree.path, workflow, homeOf(harness)));
        if (String(there?.effects) === String(read?.review?.effects)) message.digest = there?.digest;
      }
      const moved = tree && (await newChat(tree.path, message, harness));
      if (tree) await loadSpaces();
      if (moved && leave) {  // This one stays, for the next message.
        clearSent(chat.id, draft);
        setDraft(chat.id, { apart });
      }
      else if (moved) {
        setDraft(moved.id, clearSent(chat.id, draft));
        await closeSession(chat);
        open(moved.space, { kind: "chat", ref: moved.id });
      }
    } else {
      const sent = await deliver(chat.id, message, now);
      if (sent && leave) await goOn();
      else if (sent && isTouch()) {
        box.current?.blur();
        setUsed(false);
      }
    }
    setBusy(false);
  }

  // How many messages back the box shows; 0 is what is being written now.
  const recalled = useRef(0);
  /** Bring back a message sent before, the way a terminal does. */
  function recall(step: 1 | -1): boolean {
    const sent = (useWork.getState().chats[chat.id]?.items ?? [])
      .filter((item): item is UserItem => item.kind === "user" && !item.flows && !!item.text.trim());
    const next = recalled.current + step;
    if (next < 0 || next > sent.length || (recalled.current === 0 && draft.text)) return false;
    recalled.current = next;
    const text = next ? sent[sent.length - next].text : "";
    if (text !== draft.text) nextCaret.current = text.length;
    setDraft(chat.id, { text });
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (listed) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        return setPicked((picked + step + choices.length) % choices.length);
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        return choose(picked);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        return setClosed(draft.text);
      }
    }
    const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if (event.key === "ArrowUp" && plain && !draft.text.slice(0, caret).includes("\n") && recall(1)) event.preventDefault();
    if (event.key === "ArrowDown" && plain && recalled.current && !draft.text.slice(caret).includes("\n") && recall(-1)) event.preventDefault();
    // On a phone Enter starts a new line, since it has no other way to. Its button sends.
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && (!isTouch() || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      const other = event.metaKey || event.ctrlKey;
      void submit({ now: other && working, leave: other && !working });
    } else if (event.key === "Enter" && !event.altKey && nextItem(event.currentTarget)) event.preventDefault();
    if (event.key.toLowerCase() === "s" && (isMac ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (!empty) stash(chat.id, draft);
      else if (stashed.length) unstash(chat.id, stashed[0].at);
    }
    // Shift with it pastes long text as it is.
    asItIs.current = event.shiftKey;
  }

  async function attachAll(chosen: File[]) {
    await Promise.all(chosen.map((file) => attach(chat.id, file, chat.images && !workflow)));
  }

  // Files can be dropped anywhere on the pane.
  const [over, setOver] = useState(false);
  const drop = useRef(attachAll);
  drop.current = attachAll;
  useEffect(() => {
    const pane = card.current?.closest<HTMLElement>("[data-pane]") ?? card.current;
    if (!pane || !writes) return;
    const stop = new AbortController();
    const on = (name: "dragover" | "dragleave" | "drop", hear: (event: DragEvent) => void) =>
      pane.addEventListener(name, (event) => { if (event.dataTransfer?.types.includes("Files")) hear(event); }, { signal: stop.signal });
    on("dragover", (event) => { event.preventDefault(); setOver(true); });
    on("dragleave", (event) => { if (!pane.contains(event.relatedTarget as Node | null)) setOver(false); });
    on("drop", (event) => { event.preventDefault(); setOver(false); void drop.current([...event.dataTransfer!.files]); });
    return () => stop.abort();
  }, [writes, chat.id, fresh]);

  function onPaste(event: ClipboardEvent) {
    const chosen = [...event.clipboardData.files];
    const text = event.clipboardData.getData("text/plain");
    if (text.length > LONG_PASTE && !asItIs.current) {
      event.preventDefault();
      return void attachAll([new File([text], "pasted text.txt", { type: "text/plain" })]);
    }
    // Text copied from an office program comes with a picture of itself.
    if (!chosen.length || text) return;
    event.preventDefault();
    void attachAll(chosen);
  }

  const asItIs = useRef(false);
  const stashed = useStash((s) => s.stashed);
  const attached = draft.attached ?? [];
  const empty = !draft.text.trim() && !draft.images.length && !attached.length;
  const ready = !attaching && (workflow ? !!info && !wrong && !wants.length : !empty);
  // While a workflow runs, an untouched box offers to stop it.
  const stops = working && (workflow ? !draft.text.trim() : empty);
  // On a phone a box that nobody writes in leaves the room to the flow, also when a workflow in it asks something.
  const small = !used && writes && empty && (!workflow || working);
  const main = info?.inputs?.find((input) => input.name === info.main);
  // Nothing has to be filled in, and nothing is.
  const asIs = !!info?.inputs?.length && ready && empty && !Object.values(draft.inputs ?? {}).some((value) => value.trim());
  const placeholder = small ? (working ? "Write the next message" : "Ask for a change")
    : working ? "Write the next message. It waits for this turn to end."
    : workflow ? `${main?.about || `What should ${workflow} work on?`}${main?.default ? ` (${main.default}, if you write nothing)` : ""}`
    : "Ask for a change. @ for a file or a flow, # an issue, / a command or a workflow.";
  const fields = info && !info.error && !small
    && <Fields key={info.name} info={info} draft={draft} chat={chat.id} all={options} first={fresh} onSubmit={() => void submit()} />;
  return (
    <div className="relative" data-composer={chat.id}>
      {listed && (
        <div role="listbox" aria-label={mention?.kind === "file" ? "Files and flows" : mention?.kind === "issue" ? "Issues and pull requests" : "Commands"}
          // No higher than the pane, which is low while a phone shows its keyboard.
          ref={(list) => {
            const pane = list?.closest("[data-pane]");
            if (pane) list!.style.maxHeight = `${Math.max(88, Math.min(288, list!.parentElement!.getBoundingClientRect().top - pane.getBoundingClientRect().top - 8))}px`;
          }}
          className="absolute inset-x-0 bottom-full z-dropdown mb-1 max-h-72 overflow-y-auto rounded-md border border-border bg-card p-1 shadow-xl">
          {choices.map((choice, index) => (
            <button key={choice.workflow ? `workflow:${choice.workflow}` : choice.flow?.id ?? choice.value} type="button" role="option" aria-selected={index === picked}
              ref={index === picked ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseDown={(e) => { e.preventDefault(); choose(index); }}
              className="flex min-h-7 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-body aria-selected:bg-muted hover:bg-muted/60 pointer-coarse:min-h-10 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
              {choice.icon}
              <span className={cn("shrink-0", choice.flow && "max-w-[70%] truncate")}>{choice.name}</span>
              <span className="truncate text-label text-muted-foreground">{choice.hint}</span>
            </button>
          ))}
        </div>
      )}
      {draft.unsent && !busy && (
        <p role="status" className="mb-2 flex flex-wrap items-center gap-x-3 text-body text-muted-foreground">
          There is no connection. This is sent as soon as it is back.
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(chat.id, {})}>Do not send it</Button>
        </p>
      )}
      {wrong && <p role="alert" className="mb-2 whitespace-pre-wrap break-words text-body text-destructive">{wrong}</p>}
      <div
        ref={card}
        className={cn("rounded-lg border-[1.5px] border-border bg-field transition-colors focus-within:border-flow", small && "flex items-center", over && "border-flow ring-1 ring-flow")}
        onFocus={() => setUsed(true)}
        onBlur={() => {
          if (fresh || !isTouch()) return;
          // Not while one of its menus has the focus.
          setTimeout(() => {
            if (!card.current?.contains(document.activeElement) && !document.querySelector("[data-radix-popper-content-wrapper]")) setUsed(false);
          }, 200);
        }}
      >
        {(draft.images.length > 0 || attached.length > 0 || attaching > 0) && (
          <div className="flex flex-wrap items-end gap-2 px-3 pt-3">
            {draft.images.map((image, index) => (
              <div key={index} className="relative">
                <img alt={`Attached picture ${index + 1}`} src={`data:${image.mime};base64,${image.data}`} className="h-16 rounded-sm border border-border" />
                <IconButton label="Remove picture" className="absolute -right-2 -top-2 size-5 border border-border bg-card after:absolute after:-inset-2 pointer-coarse:size-7"
                  onClick={() => setDraft(chat.id, { images: draft.images.filter((_, at) => at !== index) })}>
                  <X />
                </IconButton>
              </div>
            ))}
            {attached.map((file) => (
              <span key={file.id} className="inline-flex h-8 max-w-60 items-center gap-1.5 rounded-sm border border-border pl-2 text-body">
                <AttachedFile file={file} />
                <IconButton label={`Remove ${file.name}`} onClick={() => setDraft(chat.id, { attached: attached.filter((other) => other !== file) })}><X /></IconButton>
              </span>
            ))}
            {attaching > 0 && <span role="status" className="text-label text-muted-foreground">Attaching…</span>}
          </div>
        )}
        {!fresh && fields}
        {fresh && main && <p aria-hidden className="px-4 pt-3 text-body">{main.name}</p>}
        {writes && <textarea
          ref={box}
          rows={small ? 1 : 2}
          value={draft.text}
          aria-label={workflow ? `Message to ${workflow}` : "Message to the agent"}
          placeholder={placeholder}
          onChange={(e) => {
            recalled.current = 0;
            if (!draft.text && !workflow) markWriting(chat.id);
            setDraft(chat.id, { text: e.target.value });
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={() => void loadFiles(chat.space).catch(() => {})}
          className={cn("block w-full resize-none bg-transparent px-4 text-read leading-relaxed outline-none", small ? "min-w-0 flex-1 py-2.5" : fresh && main ? "pb-1 pt-1" : "pb-1 pt-3.5")}
        />}
        {fresh && fields}
        <div className={cn("flex flex-wrap items-center gap-x-0.5 gap-y-1", small ? "p-1" : "px-2 pb-2", (!writes || (fresh && fields)) && "pt-2", fresh && fields && "border-t border-border")}
          onClick={(e) => {
            // After a choice in a menu, go on writing. A phone would open its keyboard.
            const chose = (e.target as HTMLElement).closest("[role=dialog] button:not([data-stay])");
            if (chose && !isTouch()) box.current?.focus();
          }}>
          {fresh && !several && place && canMove && (
            <Menu label="Where to work" heading={workflow ? "Where should it run?" : "Where should the agent work?"} items={[
              { label: `This folder${place.branch ? ` (${place.branch})` : ""}`, hint: "Next to your own changes", icon: <Folder />, checked: !apart, onSelect: () => setDraft(chat.id, { apart: false }) },
              { label: "A new worktree", hint: "Its own branch and copy of the files", icon: <FolderGit2 />, checked: apart, onSelect: () => setDraft(chat.id, { apart: true }) },
            ]}>
              <button type="button" className={picker}>
                {apart ? <FolderGit2 /> : <Folder />}
                <span className="truncate">{apart ? "New worktree" : "This folder"}</span><ChevronDown />
              </button>
            </Menu>
          )}
          {/* The two ways to begin stand above. */}
          {!small && !(fresh && workflow) && <Pickers chat={chat} working={working} workflows={fresh ? [] : workflows ?? []} agents={agents} onLook={() => loadAgents(true).then(setAgents, () => {})} />}
          {canAskMore && <Others chat={chat} agents={agents} chosen={others} onChange={setOthers} apart={chat.level !== "plan"} className={picker} />}
          {!small && info?.inputs?.some((input) => input.name !== info.main && input.default !== null) && (
            <button type="button" aria-pressed={options} onClick={() => setOptions(!options)} className={cn(picker, "aria-pressed:bg-muted aria-pressed:text-foreground")}>
              <SlidersHorizontal /> Options
            </button>
          )}
          {!small && !fresh && read?.review && <EffectsMenu review={read.review} space={chat.space} className={picker} />}
          {stashed.length > 0 && empty && !small && writes && (
            <Menu label="Put aside" heading="Messages you put aside" className="w-80" items={stashed.map(({ at, draft: put }) => ({
              label: put.text.trim().split("\n")[0] || put.attached?.[0]?.name || "Picture", hint: `${ago(at / 1000)} ago`.replace("now ago", "just now"),
              icon: <Archive />, onSelect: () => unstash(chat.id, at),
            }))}>
              <button type="button" className={picker}><Archive /> {stashed.length} put aside</button>
            </Menu>
          )}
          <span className="ml-auto flex items-center gap-0.5">
            {fresh && wants.length > 0 && <span className="px-1.5 text-label text-muted-foreground max-sm:hidden">Needs {wants.join(", ")}</span>}
            {writes && (
              <>
                <input ref={chooser} type="file" multiple hidden
                  onChange={(e) => { void attachAll([...(e.target.files ?? [])]); e.target.value = ""; }} />
                <IconButton label="Attach files" onClick={() => chooser.current?.click()}><Paperclip /></IconButton>
              </>
            )}
            {!small && !several && (
              <LaterMenu disabled={!ready || busy} chat={chat.id} git={!!place?.space.git} onDone={() => clearSent(chat.id, draft)}
                body={() => ({
                  message: compose(), space: chat.space, harness: chat.harness ?? "", level: chat.level ?? "ask",
                  picked: chat.options.map((option): [string, string] => [option.id, option.current]),
                  ...(fresh && apart ? { apart } : { chat: chat.id }),
                })}
                more={[
                  ...(working ? [] : [{ label: fresh ? "Send, and write another" : "Send, and see what waits", hint: fresh ? "This one works in the background" : "The next flow that needs you", shortcut: "Mod+Enter", icon: <SendHorizontal />, onSelect: () => void submit({ leave: true }) }]),
                  { label: "Put it aside", hint: "Write it later", shortcut: "Mod+S", icon: <Archive />, onSelect: () => stash(chat.id, draft) },
                ]} />
            )}
            {working && ready && !stops && (
              <IconButton label="Stop the agent and send this now" onClick={() => void submit({ now: true })}><Zap /></IconButton>
            )}
            {stops ? (
              <Stop flow={chat.id} stopping={chat.stopping} />
            ) : (
              <button type="button" data-send aria-label={working ? "Send after this turn" : workflow ? `Run ${workflow}` : "Send"}
                title={wants.length ? `Fill in ${wants.join(", ")} first` : working ? "Send after this turn" : workflow ? "Run (Enter)" : `Send (Enter). ${keys("Mod+Enter")} also ${fresh ? "opens another flow" : "goes to the next that needs you"}`}
                disabled={!ready || busy} onClick={() => void submit()}
                className="inline-flex h-8.5 min-w-9.5 items-center justify-center gap-1.5 rounded-sm bg-primary px-2 text-body font-semibold text-primary-foreground transition-colors hover:brightness-110 disabled:bg-muted disabled:text-muted-foreground disabled:brightness-100 pointer-coarse:h-11 pointer-coarse:min-w-11">
                {working ? <ListPlus className="size-4" /> : workflow ? <><Play className="size-3.5" /> {asIs ? "Run with the defaults" : "Run"}</> : <ArrowUp className="size-4" />}
              </button>
            )}
          </span>
        </div>
      </div>
      {fresh && read?.review && (
        <section aria-label="What it may do" className="mt-4">
          <h3 className="mb-2 font-sans text-body font-normal normal-case tracking-normal">What it may do</h3>
          <Effects review={read.review} space={chat.space} />
        </section>
      )}
    </div>
  );
}

function Pickers({ chat, working, workflows, agents, onLook }: {
  chat: ChatDetail; working: boolean; workflows: WorkflowInfo[]; agents: Harness[];
  /** Someone wants to choose an agent. */
  onLook: () => void;
}) {
  const level = chat.level ?? "ask";
  const workflow = workflowOf(chat.harness);
  const change = (harness: string) => {
    if (harness !== chat.harness) void act(api.changeChat(chat.id, { harness }));
  };
  // Those the person works with come first. There are dozens of others.
  const used = new Set(useWork.getState().sessions.map((session) => session.harness));
  const first = agents.filter((agent) => agent.available && (used.has(agent.id) || agent.installed))
    .sort((a, b) => Number(used.has(b.id)) - Number(used.has(a.id)));
  const others = agents.filter((agent) => !first.includes(agent)).sort((a, b) => Number(b.available) - Number(a.available));
  const answers: (MenuItem | null)[] = [...first, ...others].map((agent) => ({
    label: agent.id,
    icon: <Bot />,
    hint: !agent.available ? "Not installed" : agent.plan?.length ? agent.plan.map(short).join(" · ") : agent.installed ? undefined : "Fetched when first used",
    disabled: !agent.available || working,
    checked: agent.id === chat.harness,
    onSelect: () => { usePrefs.setState({ harness: agent.id }); change(agent.id); },
  }));
  if (workflows.length) {
    answers.splice(first.length, 0, null, ...workflows.map((w): MenuItem => ({
      label: w.name,
      icon: <Workflow />,
      hint: w.error ? "Its file has a mistake. Open it" : w.description?.split("\n")[0],
      disabled: !w.error && working,
      checked: w.name === workflow,
      onSelect: () => (w.error ? openFile(chat.space, recipeOf(w.name)) : change(WORKFLOW + w.name)),
    })), null);
  } else if (first.length && others.length) answers.splice(first.length, 0, null);
  return (
    <>
      <Menu label="Who answers" heading={workflows.length ? "An agent or a workflow" : "Which agent?"} items={answers} onOpen={onLook}>
        <button type="button" data-pick="agent" aria-label={`Answers: ${workflow ?? chat.harness}`} className={cn(picker, "text-foreground")}>
          {workflow && <Workflow />}<span className="truncate">{workflow ?? chat.harness}</span><ChevronDown />
        </button>
      </Menu>
      {chat.connecting && !chat.options.length && (
        <span className="px-1.5 text-label text-muted-foreground" role="status">Starting…</span>
      )}
      {chat.options.filter(usual).map((option) => (
        <Menu key={option.id} label={option.name} heading={option.name} items={choicesOf(chat, option)}>
          <button type="button" data-pick={option.category} title={option.name} className={picker}>
            <span className="truncate">{chosen(option)?.name ?? option.current}</span><ChevronDown />
          </button>
        </Menu>
      ))}
      <MoreOptions chat={chat} options={chat.options.filter((option) => !usual(option))} />
      {!workflow && <Menu label="Permissions" heading="What the agent may do" items={(Object.keys(LEVEL_NAMES) as Level[]).map((name) => ({
        label: LEVEL_NAMES[name].name, hint: LEVEL_NAMES[name].hint, checked: name === level,
        onSelect: () => {
          usePrefs.setState({ level: name });
          void act(api.changeChat(chat.id, { level: name }));
        },
      }))}>
        <button type="button" data-pick="level" title={chat.note ?? "What the agent may do"} className={cn(picker, level === "full" && "text-warning")}>
          <span className="truncate">{LEVEL_NAMES[level].name}{chat.note && " *"}</span><ChevronDown />
        </button>
      </Menu>}
      {!workflow && <Meter chat={chat} className={picker} />}
    </>
  );
}

/** What people choose often. The rest, such as "Off", says nothing without its name. */
const usual = (option: AgentOption) => ["model", "thought_level"].includes(option.category ?? "") || /^(model|effort)$/i.test(option.id);
const chosen = (option: AgentOption) => option.choices.find((choice) => choice.value === option.current);
const plain = (option: AgentOption) => /^(off|default|standard|none)\b/i.test(chosen(option)?.name ?? option.current);

function pick(chat: ChatDetail, option: AgentOption, value: string) {
  const { harness = "" } = chat;
  usePrefs.setState((s) => ({ picked: { ...s.picked, [harness]: { ...s.picked[harness], [option.id]: value } } }));
  void act(api.changeChat(chat.id, { option: option.id, value }));
}

const choicesOf = (chat: ChatDetail, option: AgentOption): MenuItem[] => option.choices.map((choice) => ({
  label: choice.name, hint: choice.description ?? undefined, checked: choice.value === option.current,
  onSelect: () => pick(chat, option, choice.value),
}));

/** An agent's other options behind one button, which names those that are not as usual. */
function MoreOptions({ chat, options }: { chat: ChatDetail; options: AgentOption[] }) {
  const [inside, setInside] = useState<string | null>(null);
  if (!options.length) return null;
  const option = options.find((one) => one.id === inside);
  const items = option ? choicesOf(chat, option) : options.map((one): MenuItem => {
    const other = one.choices.find((choice) => choice.value !== one.current);
    const simple = one.choices.length === 2 && !!other;
    return {
      label: one.name, hint: chosen(one)?.name ?? one.current, checked: !plain(one), stay: true,
      onSelect: () => (simple ? pick(chat, one, other.value) : setInside(one.id)),
    };
  });
  const names = options.filter((one) => !plain(one)).map((one) => (/^on$/i.test(chosen(one)?.name ?? "") ? one.name : chosen(one)?.name ?? one.current));
  return (
    <Menu label="More options" heading={option?.name ?? "More options"} items={items} onOpen={() => setInside(null)}>
      <button type="button" aria-label={["More options", ...names].join(", ")} title="More options" className={cn(picker, names.length && "text-foreground")}>
        <SlidersHorizontal />{names.length > 0 && <span className="truncate">{names.join(", ")}</span>}
      </button>
    </Menu>
  );
}

/** Messages waiting for the current turn to end. */
export function Queue({ chat }: { chat: ChatDetail }) {
  if (!chat.queue.length || chat.held) return null;
  const edit = async (id: string) => {
    const message = await act(api.unqueue(chat.id, id));
    if (!message) return;
    addDraft(chat.id, message);
  };
  return (
    <div className="mb-2 rounded-md border border-border bg-card p-1">
      {chat.paused && (
        <div className="flex items-center gap-2 px-2 py-1 text-body text-muted-foreground">
          <span className="flex-1">Waiting messages are on hold.</span>
          <button type="button" onClick={() => void act(api.resumeQueue(chat.id))}
            className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-primary hover:bg-muted"><Play className="size-3" /> Send them</button>
        </div>
      )}
      {chat.queue.map((message) => (
        <div key={message.id} className="flex min-h-8 items-center gap-1 pl-2 text-body">
          <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{message.flows ? `${message.flows.map((flow) => flow.title).join(", ")}${message.flows.some((flow) => !flow.url) ? " reported back" : ""}` : message.text || (message.images?.length ? "Picture" : message.attached?.[0]?.name ?? "Another run")}</span>
          <IconButton label="Stop the agent and send this now" onClick={() => void act(api.sendNow(chat.id, message.id))}><Zap /></IconButton>
          {!message.flows && <IconButton label="Edit" onClick={() => void edit(message.id)}><PencilLine /></IconButton>}
          <IconButton label="Remove" onClick={() => void act(api.unqueue(chat.id, message.id))}><X /></IconButton>
        </div>
      ))}
    </div>
  );
}
