import { memo, useMemo, useState } from "react";
import { CopyPlus, CornerDownRight, CornerLeftUp, FileText, History, ListTodo, PencilLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { act, addTo, copyChat, newChat, open, openNamed, setDraft, workflowOf, type Draft } from "./actions";
import { api } from "./api";
import { Answered } from "./Asks";
import { filesChanged } from "./data";
import { CopyIcon, Markdown } from "./Markdown";
import { RunCard } from "./RunThread";
import { blocks, Fold, Plan, plural, Steps } from "./Steps";
import { useWork } from "./store";
import { FlowCard, Reported } from "./Subflows";
import type { Item, TurnEndItem, UserItem } from "./types";
import { Counts, fileName, IconButton, took } from "./ui";

const restoreFiles = async (session: string, message: string) => {
  if (!window.confirm("Put this folder's files back as they were before this message? Changes made after it are undone, yours too.")) return;
  await act(api.rewind(session, message));
  filesChanged();
};

const again = ({ text, images, attached, inputs }: UserItem): Draft => ({ text, images, attached, inputs });

/** Write a message again: here, where it takes back all that came after it, or in a copy. */
function GoBack({ item, session, space, previous, opened, onClose }: {
  item: UserItem; session: string; space: string;
  /** The item before the message, where a copy ends. */
  previous?: string;
  opened: boolean; onClose: () => void;
}) {
  const [files, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
    onClose();
  };
  const here = async () => {
    if (!(await act(api.cutChat(session, item.id, files)))) return;
    setDraft(session, again(item));
    if (files) filesChanged();
  };
  const apart = async () => {
    if (previous) return copyChat(space, session, previous, again(item));
    const chat = await newChat(space, undefined, item.to);
    if (!chat) return;
    setDraft(chat.id, again(item));
    open(space, { kind: "chat", ref: chat.id });
  };
  return (
    <Dialog open={opened} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Write this message again</DialogTitle>
          <DialogDescription>The message and everything after it leave this flow. To keep them, write it in a copy.</DialogDescription>
        </DialogHeader>
        {item.snapshot && (
          <label className="flex items-start gap-2 text-body">
            <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} className="mt-0.5 accent-primary" />
            <span>Put the files back too
              <span className="block text-label text-muted-foreground">As they were before this message. Later changes are undone, yours too.</span>
            </span>
          </label>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" variant="outline" disabled={busy || files} onClick={() => void go(apart)}>Write in a copy</Button>
          <Button type="button" disabled={busy} onClick={() => void go(here)}>Write here</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const User = memo(function User({ item, session, space, previous, busy, named }: {
  item: UserItem; session: string; space: string; previous?: string; busy: boolean;
  /** Someone else answers from here on, so say who. */
  named: boolean;
}) {
  const inputs = Object.entries(item.inputs ?? {});
  const [back, setBack] = useState(false);
  return (
    <div className="group/user mt-6 flex flex-col items-end first:mt-0">
      {named && item.to && (
        <p className="mb-1 flex items-center gap-1.5 text-label text-muted-foreground"><CornerDownRight className="size-3" /> To {workflowOf(item.to) ?? item.to}</p>
      )}
      <div className="max-w-[85%] rounded-md bg-muted px-3.5 py-2.5">
        {item.images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {item.images.map((image, index) => (
              <img key={index} alt="Attached" src={`data:${image.mime};base64,${image.data}`}
                className="max-h-48 max-w-full rounded-sm border border-border" />
            ))}
          </div>
        )}
        {!!item.attached?.length && (
          <p className="mb-1 flex flex-wrap gap-x-3 text-body text-muted-foreground">
            {item.attached.map((file) => <span key={file.id} className="inline-flex min-w-0 items-center gap-1.5"><FileText className="size-3.5 shrink-0" /><span className="truncate">{file.name}</span></span>)}
          </p>
        )}
        {(item.text || !(inputs.length || item.attached?.length || item.images.length)) && (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{item.text || "Run it"}</p>
        )}
        {inputs.map(([name, value]) => (
          <p key={name} className="whitespace-pre-wrap break-words text-body leading-relaxed"><span className="text-muted-foreground">{name}</span> {value}</p>
        ))}
      </div>
      <div className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/user:opacity-100 pointer-coarse:opacity-100">
        {item.snapshot && (
          <IconButton label="Restore files to before this message" disabled={busy}
            onClick={() => void restoreFiles(session, item.id)}>
            <History />
          </IconButton>
        )}
        <IconButton label="Write this message again" disabled={busy} onClick={() => setBack(true)}><PencilLine /></IconButton>
        <CopyIcon text={item.text} label="Copy message" />
      </div>
      <GoBack item={item} session={session} space={space} previous={previous} opened={back} onClose={() => setBack(false)} />
    </div>
  );
});

/** Put what the agent said last in the message being written in the flow above. */
function addToParent(id: string, parent: string, end: string) {
  const { chats, sessions } = useWork.getState();
  const items = chats[id]?.items ?? [];
  const said = items.slice(0, items.findIndex((item) => item.id === end)).filter((item) => item.kind === "assistant" && !item.within).pop();
  const flow = sessions.find((s) => s.id === parent);
  if (flow && said?.kind === "assistant") addTo(flow, said.text.trim().replace(/^/gm, "> ") + "\n\n");
}

const TurnEnd = memo(function TurnEnd({ item, space, session, parent, busy }: {
  item: TurnEndItem; space: string; session: string; parent?: string; busy: boolean;
}) {
  const [all, setAll] = useState(false);
  const { files, before, after } = item;
  const ended = { cancelled: "Stopped after", refusal: "The agent declined after", max_tokens: "Ran out of room after", max_turn_requests: "Reached its step limit after" }[item.reason] ?? "Worked for";
  const message = item.id.replace(/-end$/, "");
  const shown = all ? files : files.slice(0, 6);
  const review = (path?: string) => {
    if (!before || !after) return;
    open(space, {
      kind: "changes", ref: `turn:${before}`, path, stamp: Date.now(),
      turn: { before, after, files, title: "Changes in one turn" },
    });
  };
  return (
    <div className="group/end mb-2 mt-3">
      <p className="flex min-h-7 items-center gap-1 text-label text-muted-foreground">
        {ended} {took(item.seconds)}
        <IconButton label="Copy the flow up to here" onClick={() => void copyChat(space, session, item.id)}
          className="opacity-0 focus-visible:opacity-100 group-hover/end:opacity-100 pointer-coarse:opacity-100"><CopyPlus /></IconButton>
        {parent && (
          <IconButton label="Put the answer in the flow this belongs to" onClick={() => addToParent(session, parent, item.id)}><CornerLeftUp /></IconButton>
        )}
      </p>
      {files.length > 0 && (
        <div className="mt-2 rounded-sm border border-border">
          <div className="flex min-h-9 items-center gap-2 border-b border-border px-3 text-body">
            <span className="flex-1 font-medium">{plural(files.length, "file")} changed</span>
            <button type="button" className="rounded-sm px-2 py-1 text-primary hover:bg-muted" onClick={() => review()}>Review</button>
            <button type="button" disabled={busy} className="rounded-sm px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
              onClick={() => void restoreFiles(session, message)}>Undo</button>
          </div>
          <ul className="p-1">
            {shown.map((file) => (
              <li key={file.path}>
                <button type="button" onClick={() => review(file.path)} title={file.path}
                  className="flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-10">
                  <span className="truncate">{fileName(file.path)}</span>
                  <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{file.path.slice(0, -fileName(file.path).length - 1)}</span>
                  <Counts added={file.added} removed={file.removed} />
                </button>
              </li>
            ))}
            {files.length > shown.length && (
              <li><button type="button" onClick={() => setAll(true)} className="min-h-7 px-2 text-body text-muted-foreground hover:text-foreground">
                Show {files.length - shown.length} more
              </button></li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
});

const PAGE = 120;

export const Transcript = memo(function Transcript({ items, session, parent, space, working, pinned }: {
  items: Item[];
  session: string;
  /** The flow this one belongs to. */
  parent?: string;
  space: string;
  working: boolean;
  /** The plan shown above the message box, so not here too. */
  pinned?: string;
}) {
  const [limit, setLimit] = useState(PAGE);
  const all = useMemo(() => blocks(items), [items]);
  const shown = all.slice(-limit);
  const lastRun = items.filter((item) => item.kind === "run").pop()?.id;
  // The messages after which someone else answers.
  const turns = useMemo(() => {
    const users = items.filter((item) => item.kind === "user" && !item.flows) as UserItem[];
    return new Set(users.filter((item, at) => (at ? item.to !== users[at - 1].to : !!workflowOf(item.to))).map((item) => item.id));
  }, [items]);
  const onFile = useMemo(() => (path: string, line?: number) => openNamed(space, path, line), [space]);
  return (
    <>
      {all.length > shown.length && (
        <button type="button" onClick={() => setLimit(limit + PAGE)}
          className="mx-auto mb-4 block rounded-sm px-3 py-1.5 text-body text-muted-foreground hover:bg-muted">
          Show earlier messages
        </button>
      )}
      {shown.map((block, index) => {
        if (block.kind === "steps") {
          return <Steps key={block.id} steps={block.steps} live={working && index === shown.length - 1} />;
        }
        const { item } = block;
        switch (item.kind) {
          case "user":
            if (item.flows) return <Reported key={item.id} item={item} />;
            return <User key={item.id} item={item} session={session} space={space} previous={items[items.indexOf(item) - 1]?.id}
              busy={working} named={turns.has(item.id)} />;
          case "run":
            return <RunCard key={item.id} item={item} space={space} last={item.id === lastRun} />;
          case "flow":
            return <FlowCard key={item.id} item={item} space={space} />;
          case "form":
            return <Answered key={item.id} form={item} />;
          case "assistant":
            return (
              <div key={item.id} className="my-2 text-sm leading-relaxed">
                <Markdown text={item.text} onFile={onFile} />
              </div>
            );
          case "plan":
            return item.id === pinned ? null : (
              <Fold key={item.id} icon={<ListTodo />} title={`Plan: ${item.entries.filter((e) => e.status === "completed").length} of ${item.entries.length} done`}>
                <Plan item={item} />
              </Fold>
            );
          case "notice":
            return (
              <p key={item.id} role={item.tone === "error" ? "alert" : undefined}
                className={cn("my-3 whitespace-pre-wrap break-words rounded-sm border px-3 py-2 text-body",
                  item.tone === "error" ? "border-destructive/60 text-destructive" : "border-border text-muted-foreground")}>
                {item.text}
                {/* Only as the last thing said: later it would undo newer work too. */}
                {item.snapshot && index === shown.length - 1 && (
                  <button type="button" className="ml-2 rounded-sm text-primary hover:underline"
                    onClick={() => void act(api.rewind(session, item.id)).then(filesChanged)}>Undo</button>
                )}
              </p>
            );
          case "turn_end":
            return <TurnEnd key={item.id} item={item} space={space} session={session} parent={parent} busy={working} />;
          default:
            return null;
        }
      })}
    </>
  );
});
