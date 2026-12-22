import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
  ArrowUp, ChevronDown, CornerDownRight, FolderGit2, Folder, ImagePlus, ListPlus, PencilLine, Play, Square, X, Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { act, clearSent, closeSession, loadAgents, newChat, open, setDraft, useDraft, usePrefs } from "./actions";
import { api, type Message } from "./api";
import { loadFiles, loadSpaces, placeOf, useData, useFiles } from "./data";
import { best } from "./fuzzy";
import type { ChatDetail, Harness, Level } from "./types";
import { fileName, folderOf, IconButton, isMac, Menu } from "./ui";

export const LEVEL_NAMES: Record<Level, { name: string; hint: string }> = {
  plan: { name: "Plan only", hint: "Reads and proposes. Changes nothing." },
  ask: { name: "Ask first", hint: "Asks before each edit and command." },
  edits: { name: "Edit files", hint: "Edits on its own. Asks before other steps." },
  full: { name: "Full access", hint: "Does everything without asking." },
};

const picker =
  "inline-flex h-7 min-w-0 max-w-48 items-center gap-1 rounded-sm px-1.5 text-label text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 pointer-coarse:h-10 [&_svg]:size-3 [&_svg]:shrink-0";

const readImage = (file: File) =>
  new Promise<{ mime: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ mime: file.type, data: String(reader.result).split(",")[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** The word being typed at the caret, when it asks for a list: `@file` or `/command`. */
export function mentionAt(text: string, caret: number): { kind: "file" | "command"; query: string; from: number } | null {
  const before = text.slice(0, caret);
  const command = /^\/(\S*)$/.exec(before);
  if (command) return { kind: "command", query: command[1], from: 0 };
  const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
  return file ? { kind: "file", query: file[1], from: caret - file[1].length - 1 } : null;
}

export function Composer({ chat, fresh, focused }: {
  chat: ChatDetail;
  /** Nothing was sent yet, so where to work can still change. */
  fresh: boolean;
  focused: boolean;
}) {
  const draft = useDraft(chat.id);
  const box = useRef<HTMLTextAreaElement>(null);
  const pictures = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const nextCaret = useRef<number | null>(null);
  const [picked, setPicked] = useState(0);
  const [closed, setClosed] = useState("");
  const [busy, setBusy] = useState(false);
  const [apart, setApart] = useState(false);
  const place = placeOf(useData((s) => s.spaces), chat.space);
  const files = useFiles(chat.space)?.files;
  const working = chat.state === "working" || chat.state === "blocked";

  useEffect(() => { if (focused) box.current?.focus({ preventScroll: true }); }, [focused, chat.id]);

  // Grow with the text, up to a third of the screen.
  useLayoutEffect(() => {
    const area = box.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, window.innerHeight / 3)}px`;
    if (nextCaret.current !== null) {
      area.focus();
      area.setSelectionRange(nextCaret.current, nextCaret.current);
      setCaret(nextCaret.current);
      nextCaret.current = null;
    }
  }, [draft.text]);

  const mention = mentionAt(draft.text, caret);
  const choices = useMemo(() => {
    if (!mention) return [];
    if (mention.kind === "command") {
      return best(chat.commands, mention.query, (c) => c.name, 40)
        .map((c) => ({ value: `/${c.name}`, name: `/${c.name}`, hint: c.description }));
    }
    return best(files ?? [], mention.query, (path) => path, 30)
      .map((path) => ({ value: `@${path}`, name: fileName(path), hint: folderOf(path) }));
  }, [mention?.kind, mention?.query, chat.commands, files]); // eslint-disable-line react-hooks/exhaustive-deps
  const listed = choices.length > 0 && closed !== draft.text;
  useEffect(() => setPicked(0), [mention?.query]);

  function choose(index: number) {
    if (!mention || !choices[index]) return;
    const value = `${choices[index].value} `;
    nextCaret.current = mention.from + value.length;
    setDraft(chat.id, { text: draft.text.slice(0, mention.from) + value + draft.text.slice(caret) });
  }

  async function submit(now = false) {
    const text = draft.text.trim();
    if ((!text && !draft.images.length) || busy) return;
    const known = new Set(files);
    const message: Message = {
      text,
      images: draft.images,
      files: [...new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1].replace(/[.,;:)]+$/, "")).filter((f) => known.has(f)))],
    };
    setBusy(true);
    if (fresh && apart && place) {
      const tree = await act(api.newWorktree(place.space.path, { task: text }));
      const moved = tree && (await newChat(tree.path, message, chat.harness));
      if (tree) await loadSpaces();
      if (moved) {
        setDraft(moved.id, clearSent(chat.id, draft));
        await closeSession(chat);
        open(moved.space, { kind: "chat", ref: moved.id });
      }
    } else {
      const sent = await act(api.sendMessage(chat.id, message, now).then(() => true));
      if (sent) clearSent(chat.id, draft);
    }
    setBusy(false);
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
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void submit();
    }
    if (event.key === "." && (isMac ? event.metaKey : event.ctrlKey) && working) {
      event.preventDefault();
      void act(api.stop(chat.id));
    }
  }

  async function addImages(chosen: File[]) {
    const images = chosen.filter((file) => file.type.startsWith("image/"));
    if (!images.length) return;
    if (!chat.images) return void toast.error(`${chat.harness} does not take pictures`);
    const read = await act(Promise.all(images.map(readImage)));
    if (read) setDraft(chat.id, { images: [...draft.images, ...read] });
  }

  function onPaste(event: ClipboardEvent) {
    const images = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    if (!images.length) return;
    event.preventDefault();
    void addImages(images);
  }

  const empty = !draft.text.trim() && !draft.images.length;
  return (
    <div className="relative">
      {listed && (
        <div role="listbox" aria-label={mention?.kind === "file" ? "Files" : "Commands"}
          className="absolute inset-x-0 bottom-full z-dropdown mb-1 max-h-72 overflow-y-auto rounded-sm border border-border bg-card p-1 shadow-xl">
          {choices.map((choice, index) => (
            <button key={choice.value} type="button" role="option" aria-selected={index === picked}
              ref={index === picked ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseDown={(e) => { e.preventDefault(); choose(index); }}
              className="flex min-h-7 w-full items-baseline gap-2 rounded-sm px-2 py-1 text-left text-body aria-selected:bg-muted hover:bg-muted/60">
              <span className="shrink-0">{choice.name}</span>
              <span className="truncate text-label text-muted-foreground">{choice.hint}</span>
            </button>
          ))}
        </div>
      )}
      <div
        className="rounded-md border border-border-strong bg-card transition-colors focus-within:border-primary"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void addImages([...e.dataTransfer.files]); }}
      >
        {draft.images.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {draft.images.map((image, index) => (
              <div key={index} className="relative">
                <img alt={`Attached picture ${index + 1}`} src={`data:${image.mime};base64,${image.data}`} className="h-16 rounded-sm border border-border" />
                <IconButton label="Remove picture" className="absolute -right-2 -top-2 size-5 border border-border bg-card pointer-coarse:size-7"
                  onClick={() => setDraft(chat.id, { images: draft.images.filter((_, at) => at !== index) })}>
                  <X />
                </IconButton>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          rows={2}
          value={draft.text}
          aria-label="Message to the agent"
          placeholder={working ? "Write the next message. It waits for this turn to end." : "Ask for a change. @ adds a file, / runs a command."}
          onChange={(e) => { setDraft(chat.id, { text: e.target.value }); setCaret(e.target.selectionStart); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={() => void loadFiles(chat.space).catch(() => {})}
          className="block w-full resize-none bg-transparent px-3.5 pb-1 pt-3 text-sm leading-relaxed outline-none"
        />
        <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-2 pb-2"
          onClick={(e) => {
            // After a choice in a menu, go on writing. A phone would open its keyboard.
            const chose = (e.target as HTMLElement).closest("[role=dialog] button");
            if (chose && !window.matchMedia("(pointer: coarse)").matches) box.current?.focus();
          }}>
          {fresh && place?.space.git && (
            <Menu label="Where to work" heading="Where should the agent work?" items={[
              { label: `This folder${place.branch ? ` (${place.branch})` : ""}`, hint: "Next to your own changes", icon: <Folder />, checked: !apart, onSelect: () => setApart(false) },
              { label: "A new worktree", hint: "Its own branch and copy of the files", icon: <FolderGit2 />, checked: apart, onSelect: () => setApart(true) },
            ]}>
              <button type="button" className={picker}>
                {apart ? <FolderGit2 /> : <Folder />}
                <span className="truncate">{apart ? "New worktree" : "This folder"}</span><ChevronDown />
              </button>
            </Menu>
          )}
          <Pickers chat={chat} working={working} />
          <span className="flex-1" />
          {chat.images && (
            <>
              <input ref={pictures} type="file" accept="image/*" multiple hidden
                onChange={(e) => { void addImages([...(e.target.files ?? [])]); e.target.value = ""; }} />
              <IconButton label="Add a picture" onClick={() => pictures.current?.click()}><ImagePlus /></IconButton>
            </>
          )}
          {working && !empty && (
            <IconButton label="Stop the agent and send this now" onClick={() => void submit(true)}><Zap /></IconButton>
          )}
          {working && empty ? (
            <button type="button" aria-label="Stop the agent" title="Stop the agent" onClick={() => void act(api.stop(chat.id))}
              className="inline-flex size-8 items-center justify-center rounded-sm bg-foreground text-background hover:brightness-90 pointer-coarse:size-11">
              <Square className="size-3 fill-current" />
            </button>
          ) : (
            <button type="button" aria-label={working ? "Send after this turn" : "Send"} title={working ? "Send after this turn" : "Send (Enter)"}
              disabled={empty || busy} onClick={() => void submit()}
              className="inline-flex size-8 items-center justify-center rounded-sm bg-primary text-primary-foreground hover:brightness-110 disabled:opacity-40 pointer-coarse:size-11">
              {working ? <ListPlus className="size-4" /> : <ArrowUp className="size-4" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Pickers({ chat, working }: { chat: ChatDetail; working: boolean }) {
  const [agents, setAgents] = useState<Harness[]>([]);
  useEffect(() => { loadAgents().then(setAgents, () => {}); }, []);
  const level = chat.level ?? "ask";
  const usage = chat.usage;
  const full = usage?.size ? Math.round((usage.used / usage.size) * 100) : null;
  return (
    <>
      <Menu label="Agent" heading="Agent" items={agents.map((agent) => ({
        label: agent.id,
        hint: agent.available ? undefined : "Not installed",
        disabled: !agent.available || working,
        checked: agent.id === chat.harness,
        onSelect: () => {
          if (agent.id === chat.harness) return;
          usePrefs.setState({ harness: agent.id });
          void act(api.changeChat(chat.id, { harness: agent.id }));
        },
      }))}>
        <button type="button" className={cn(picker, "text-foreground")}><span className="truncate">{chat.harness}</span><ChevronDown /></button>
      </Menu>
      {chat.connecting && !chat.options.length && (
        <span className="px-1.5 text-label text-muted-foreground" role="status">Starting…</span>
      )}
      {chat.options.map((option) => (
        <Menu key={option.id} label={option.name} heading={option.name} items={option.choices.map((choice) => ({
          label: choice.name,
          hint: choice.description ?? undefined,
          checked: choice.value === option.current,
          onSelect: () => {
            const { harness = "" } = chat;
            usePrefs.setState((s) => ({
              picked: { ...s.picked, [harness]: { ...s.picked[harness], [option.id]: choice.value } },
            }));
            void act(api.changeChat(chat.id, { option: option.id, value: choice.value }));
          },
        }))}>
          <button type="button" title={option.name} className={picker}>
            <span className="truncate">{option.choices.find((c) => c.value === option.current)?.name ?? option.current}</span><ChevronDown />
          </button>
        </Menu>
      ))}
      <Menu label="Permissions" heading="What the agent may do" items={(Object.keys(LEVEL_NAMES) as Level[]).map((name) => ({
        label: LEVEL_NAMES[name].name, hint: LEVEL_NAMES[name].hint, checked: name === level,
        onSelect: () => {
          usePrefs.setState({ level: name });
          void act(api.changeChat(chat.id, { level: name }));
        },
      }))}>
        <button type="button" title={chat.note ?? "What the agent may do"} className={cn(picker, level === "full" && "text-warning")}>
          <span className="truncate">{LEVEL_NAMES[level].name}{chat.note && " *"}</span><ChevronDown />
        </button>
      </Menu>
      {full !== null && (
        <span className={cn("px-1.5 text-label tabular-nums text-muted-foreground", full > 80 && "text-warning")}
          title={`${usage!.used.toLocaleString()} of ${usage!.size.toLocaleString()} tokens of this agent's memory are in use${usage!.cost ? `. Cost so far: ${usage!.cost.toFixed(2)}` : ""}`}>
          {full}% full
        </span>
      )}
    </>
  );
}

/** Messages waiting for the current turn to end. */
export function Queue({ chat }: { chat: ChatDetail }) {
  const draft = useDraft(chat.id);
  if (!chat.queue.length) return null;
  const edit = async (id: string) => {
    const message = await act(api.unqueue(chat.id, id));
    if (!message) return;
    // Keep what is being written.
    setDraft(chat.id, {
      text: [message.text, draft.text].filter(Boolean).join("\n\n"),
      images: [...(message.images ?? []), ...draft.images],
    });
  };
  return (
    <div className="mb-2 rounded-sm border border-border bg-card/60 p-1">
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
          <span className="min-w-0 flex-1 truncate">{message.text || "Picture"}</span>
          <IconButton label="Stop the agent and send this now" onClick={() => void act(api.sendNow(chat.id, message.id))}><Zap /></IconButton>
          <IconButton label="Edit" onClick={() => void edit(message.id)}><PencilLine /></IconButton>
          <IconButton label="Remove" onClick={() => void act(api.unqueue(chat.id, message.id))}><X /></IconButton>
        </div>
      ))}
    </div>
  );
}
