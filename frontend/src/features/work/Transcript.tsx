import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CopyPlus, CornerDownRight, CornerLeftUp, History, ListTodo, PencilLine, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { act, addDraft, addTo, copyChat, nameFlow, newChat, open, setDraft, showSession, workflowOf, type Draft } from "./actions";
import { readAloud, useAloud } from "./aloud";
import { api } from "./api";
import { Answered } from "./Asks";
import { filesChanged } from "./data";
import { useGoal } from "./Find";
import { scrollerOf } from "./follow";
import { GoOn } from "./Later";
import { Row } from "./Line";
import { CopyIcon, Markdown } from "./Markdown";
import { again, Retry, unheard } from "./Retry";
import { RunCard, Saved } from "./RunThread";
import { blocks, Fold, foldWays, markOf, Plan, plural, Steps, WayRow, type Block, type Way } from "./Steps";
import { AttachedFile, Picture, shownAs, Showing } from "./Shown";
import { more, useWork, whole } from "./store";
import { FlowCard, Reported } from "./Subflows";
import { Tries } from "./Tries";
import { TurnIntoButton } from "./TurnInto";
import type { FlowItem, Item, Named, TurnEndItem, UserItem } from "./types";
import { Counts, fileName, IconButton, took } from "./ui";

/** Names in a sentence. Past `most` the rest is only counted. */
const quoted = (titles: string[], most = Infinity) => {
  const names = titles.map((title) => `“${title}”`);
  if (names.length > most) names.splice(most - 1, Infinity, `${titles.length - most + 1} other flows`);
  return names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

const restoreFiles = async (session: string, message: string, beside: string[] = []) => {
  const others = beside.length ? ` What ${quoted(beside)} changed here since then is undone as well.` : "";
  if (!window.confirm(`Put this folder's files back as they were before this message? Changes made after it are undone, yours too.${others}`)) return;
  await act(api.rewind(session, message));
  filesChanged();
};

/** Write a message again: here, where it takes back all that came after it, or in a copy. */
function GoBack({ item, session, space, previous, opened, onClose }: {
  item: UserItem; session: string; space: string;
  /** The item before the message, where a copy ends. */
  previous?: string;
  opened: boolean; onClose: () => void;
}) {
  const [files, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async (work: (draft: Draft) => Promise<unknown>) => {
    setBusy(true);
    const full = await act(whole(session, item));
    if (full) await work(again(full));
    setBusy(false);
    onClose();
  };
  const here = async (draft: Draft) => {
    if (!(await act(api.cutChat(session, item.id, files)))) return;
    addDraft(session, draft);
    if (files) filesChanged();
  };
  const apart = async (draft: Draft) => {
    if (previous) return copyChat(space, session, previous, draft);
    const chat = await newChat(space, undefined, item.to);
    if (!chat) return;
    setDraft(chat.id, draft);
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

/** A message's text, where the flows it names can be opened. */
function Said({ text, about = [] }: { text: string; about?: Named[] }) {
  if (!about.length) return text;
  const parts = text.split(/(@“[^”]+”)/);
  return parts.map((part, index) => {
    const flow = about.find(({ title }) => part === nameFlow(title));
    const session = flow && useWork.getState().sessions.find((s) => s.id === flow.id);
    return session ? <button key={index} type="button" onClick={() => showSession(session)} className="text-left text-primary hover:underline">{part}</button> : part;
  });
}

const User = memo(function User({ item, session, space, previous, busy, named, start }: {
  item: UserItem; session: string; space: string; previous?: string; busy: boolean;
  /** The flow begins with it. */
  start: boolean;
  /** Someone else answers from here on, so say who. */
  named: boolean;
}) {
  const inputs = Object.entries(item.inputs ?? {});
  const [back, setBack] = useState(false);
  const long = item.text.length > 1500 || item.text.split("\n").length > 24;
  const [all, setAll] = useState(false);
  useEffect(() => { whole(session, item).catch(() => {}); }, [session, item]);
  return (
    <Row mark="you" line={start ? "from" : "full"} data-item={item.id} data-mine className={cn("group/user pb-2.5", start ? "[--at:13px]" : "pt-8 [--at:45px]")}>
      {named && item.to && (
        <p className="mb-0.5 flex min-h-6 items-center gap-1.5 text-body text-muted-foreground"><CornerDownRight className="size-3" /> To {workflowOf(item.to) ?? item.to}</p>
      )}
      <div>
        {item.images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {item.images.map((image, index) => (item.held ? <span key={index} className="h-32 w-44 animate-pulse rounded-sm bg-border" />
              : <Picture key={index} alt="Attached picture" src={`data:${image.mime};base64,${image.data}`} className="max-h-48" />
            ))}
          </div>
        )}
        {!!item.attached?.length && (
          <p className="mb-1 flex flex-wrap gap-x-3 text-body text-muted-foreground">
            {item.attached.map((file) => shownAs(file.name) === "picture" ? <Picture key={file.id} src={api.kept(file)} alt={file.name} className="max-h-48" /> : <AttachedFile key={file.id} file={file} />)}
          </p>
        )}
        {(item.text || !(inputs.length || item.attached?.length || item.images.length)) && (
          <>
            <p className={cn("whitespace-pre-wrap break-words text-pretty", item.text.length > 280 ? "text-read font-medium leading-relaxed" : "max-w-[60ch] font-display text-panel font-semibold leading-[1.45]", long && !all && "max-h-60 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]")}><Said text={item.text || "Run it"} about={item.about} /></p>
            {long && <button type="button" data-unfold={all ? undefined : ""} onClick={() => setAll(!all)} className="mt-1 text-label text-primary hover:underline pointer-coarse:min-h-11">{all ? "Show less" : "Show all of it"}</button>}
          </>
        )}
        {inputs.map(([name, value]) => (
          <p key={name} className="whitespace-pre-wrap break-words text-body leading-relaxed"><span className="text-muted-foreground">{name}</span> {value}</p>
        ))}
      </div>
      {/* Over the end of the first line, so that it takes no room. A finger cannot hover, so there it is below. */}
      <div className={cn("absolute right-0 flex rounded-sm bg-background opacity-0 transition-opacity focus-within:opacity-100 group-hover/user:opacity-100 pointer-coarse:static pointer-coarse:-ml-2.5 pointer-coarse:opacity-100", start ? "top-0" : "top-7")}>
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
    </Row>
  );
});

/** What the agent said last in the turn that ended there. */
function answerOf(id: string, end: string): string {
  const items = useWork.getState().chats[id]?.items ?? [];
  let at = items.findIndex((item) => item.id === end);
  while (at > 0) {
    const item = items[at -= 1];
    if (item.kind === "assistant" && !item.within) return item.text.trim();
    if (item.kind === "user") break;
  }
  return "";
}

/** Put the answer in the message being written in the flow above. */
function addToParent(id: string, parent: string, end: string) {
  const flow = useWork.getState().sessions.find((s) => s.id === parent);
  const said = answerOf(id, end);
  if (flow && said) addTo(flow, said.replace(/^/gm, "> ") + "\n\n");
}

const TurnEnd = memo(function TurnEnd({ item, space, session, parent, busy, last, makes }: {
  item: TurnEndItem; space: string; session: string; parent?: string; busy: boolean;
  /** The turn made a workflow of the flow. */
  makes?: boolean;
  /** Nothing comes after it, so the flow ends here. */
  last: boolean;
}) {
  const [all, setAll] = useState(false);
  const reading = useAloud((s) => s.reading === item.id);
  const { files, before, after, beside } = item;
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
    <Row line={last ? "end" : "full"} className="group/end pb-2 pt-3">
      <p className="flex min-h-7 flex-wrap items-center gap-1 text-body text-muted-foreground">
        <time dateTime={new Date(item.at * 1000).toISOString()} title={new Date(item.at * 1000).toLocaleString()}>{ended} {took(item.seconds)}</time>
        <span className={cn("flex", !reading && "opacity-0 focus-within:opacity-100 group-hover/end:opacity-100 pointer-coarse:opacity-100")}>
          <CopyIcon text={() => answerOf(session, item.id)} label="Copy the answer" />
          {"speechSynthesis" in window && (
            <IconButton label={reading ? "Stop reading" : "Read the answer aloud"} onClick={() => readAloud(item.id, answerOf(session, item.id))}>{reading ? <Square /> : <Volume2 />}</IconButton>
          )}
          <IconButton label="Go on from here in a copy" onClick={() => void copyChat(space, session, item.id)}><CopyPlus /></IconButton>
        </span>
        {parent && (
          <IconButton label="Put the answer in the flow this belongs to" onClick={() => addToParent(session, parent, item.id)}><CornerLeftUp /></IconButton>
        )}
        {last && !parent && !makes && <TurnIntoButton id={session} />}
      </p>
      {files.length > 0 && (
        <div className="mt-2 rounded-md border border-border bg-card">
          <div className="flex min-h-9 items-center gap-2 border-b border-border px-3 text-body">
            <span className="flex-1 font-medium">{plural(files.length, "file")} changed</span>
            <button type="button" className="rounded-sm px-2 py-1 text-primary hover:bg-muted" onClick={() => review()}>Review</button>
            <button type="button" disabled={busy} className="rounded-sm px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
              onClick={() => void restoreFiles(session, message, beside)}>Undo</button>
          </div>
          {!!beside?.length && <p className="px-3 pt-2 text-label text-muted-foreground">{quoted(beside, 3)} worked in this folder at the same time. Some of these changes may not be from this flow.</p>}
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
              <li><button type="button" data-unfold="" onClick={() => setAll(true)} className="min-h-7 px-2 text-body text-muted-foreground hover:text-foreground">
                Show {files.length - shown.length} more
              </button></li>
            )}
          </ul>
        </div>
      )}
    </Row>
  );
});

const isFlow = (block?: Block | Way) => block?.kind === "item" && block.item.kind === "flow" && !block.item.group;
/** Every kind of step row is as high, so its mark is always in the same place. */
const BESIDE_STEPS = "[--at:18px] pointer-coarse:[--at:24px]";

const PAGE = 30;

export const Transcript = memo(function Transcript({ items, earlier = 0, before, session, parent, space, working, over = !working, pinned }: {
  items: Item[];
  /** How many items come before these, and the last of them. */
  earlier?: number;
  before?: string | null;
  session: string;
  /** The flow this one belongs to. */
  parent?: string;
  space: string;
  working: boolean;
  /** Nothing of it goes on, so its line ends here. */
  over?: boolean;
  /** The plan shown above the message box, so not here too. */
  pinned?: string;
}) {
  // A turn that ended while someone followed it here stays open until they write again.
  const [ended] = useState(() => new Set(items.filter((item) => item.kind === "turn_end").map((item) => item.id)));
  const [opened, setOpened] = useState(new Set<string>());
  const toggle = (way: string) => setOpened((now) => new Set(now.has(way) ? [...now].filter((one) => one !== way) : [...now, way]));
  const all = useMemo(() => {
    const mine = items.map((item) => item.kind === "user" && !item.flows).lastIndexOf(true);
    const followed = new Set(items.slice(mine + 1).filter((item) => item.kind === "turn_end" && !ended.has(item.id)).map((item) => item.id));
    return foldWays(blocks(items), opened, (end) => followed.has(end));
  }, [items, opened, ended]);
  // The first one drawn. The ones after it are drawn too, so nothing moves while someone reads.
  const [first, setFirst] = useState(() => all[Math.max(0, all.length - PAGE)]?.id);
  const holds = (block: Block): boolean => block.id === first || (block.kind === "steps" && block.steps.some((step) => step.id === first));
  const at = all.findIndex((block) => (block.kind === "way" ? block.id === first || block.blocks.some(holds) : holds(block)));
  const begin = at < 0 ? Math.max(0, all.length - PAGE) : at;
  const shown = all.slice(begin);
  const top = useRef<HTMLButtonElement>(null);
  const kept = useRef<{ area: Element; left: number } | null>(null);
  const back = () => {
    if (!begin) return more(session);
    const area = scrollerOf(top.current!);
    kept.current = { area, left: area.scrollHeight - area.scrollTop };
    setFirst(all[Math.max(0, begin - PAGE)].id);
  };
  const latest = useRef(back);
  latest.current = back;
  const rest = begin > 0 || earlier > 0;
  useLayoutEffect(() => {
    // What was on screen stays there when older messages come above it.
    if (!kept.current) return;
    const { area, left } = kept.current;
    area.scrollTop = area.scrollHeight - left;
    kept.current = null;
  }, [begin, all]);
  useEffect(() => {
    if (!top.current || !window.IntersectionObserver) return;
    const near = new IntersectionObserver(([seen]) => { if (seen.isIntersecting) latest.current(); }, { root: scrollerOf(top.current), rootMargin: "1200px 0px 0px" });
    near.observe(top.current);
    return () => near.disconnect();
  }, [begin, earlier, rest]);
  useGoal(session, (wanted) => {
    const place = all.findIndex((block) => block.id === wanted);
    const way = all.find((block) => block.kind === "way" && !block.opened && block.blocks.some((inside) => inside.id === wanted));
    if (place < 0 && way) toggle(way.id);
    else if (place < 0 && earlier) more(session, wanted);
    else if (place >= 0 && place < begin) setFirst(all[Math.max(0, place - 3)].id);
    else return true;
    return false;
  });
  const lastRun = items.filter((item) => item.kind === "run").pop()?.id;
  const asked = items.filter((item): item is UserItem => item.kind === "user").pop();
  const lastNotice = items.filter((item) => item.kind === "notice").pop()?.id;
  const failed = useMemo(() => unheard(items), [items]);
  // The messages after which someone else answers.
  const turns = useMemo(() => {
    const users = items.filter((item) => item.kind === "user" && !item.flows) as UserItem[];
    return new Set(users.filter((item, at) => (at ? item.to !== users[at - 1].to : !!workflowOf(item.to))).map((item) => item.id));
  }, [items]);
  return (
    <>
      {rest && (
        <button ref={top} type="button" onClick={back}
          className="mb-4 block self-start rounded-sm px-2 py-1.5 text-body text-muted-foreground hover:bg-muted">
          Show earlier messages
        </button>
      )}
      {shown.map((block, index) => {
        if (block.kind === "steps") {
          const live = working && index === shown.length - 1;
          return <Row key={block.id} mark={live ? undefined : markOf(block.steps)} className={BESIDE_STEPS}><Steps steps={block.steps} session={session} live={live} /></Row>;
        }
        if (block.kind === "way") return <Row key={block.id} mark="done" className={BESIDE_STEPS}><WayRow way={block} onToggle={() => toggle(block.id)} /></Row>;
        const { item } = block;
        switch (item.kind) {
          case "user":
            if (item.flows) return <Reported key={item.id} item={item} />;
            return <User key={item.id} item={item} session={session} space={space} previous={items[items.indexOf(item) - 1]?.id ?? before ?? undefined}
              busy={working} named={turns.has(item.id)} start={!index && !rest} />;
          case "run":
            return <RunCard key={item.id} item={item} space={space} last={item.id === lastRun} />;
          case "flow":
            if (item.group) {
              const tries = items.filter((one): one is FlowItem => one.kind === "flow" && one.group === item.group);
              return tries[0].id === item.id && <Row key={item.id}><Tries items={tries} chat={session} space={space} busy={working} /></Row>;
            }
            return <FlowCard key={item.id} item={item} space={space} out={!isFlow(shown[index - 1])} last={!isFlow(shown[index + 1])} />;
          case "shown":
            return <Row key={item.id}><Showing item={item} /></Row>;
          case "workflow":
            return <Row key={item.id}><Saved item={item} /></Row>;
          case "form":
            return <Row key={item.id} mark="dot" className="[--at:30px]"><Answered form={item} /></Row>;
          case "assistant":
            return (
              <Row key={item.id} data-item={item.id} className="py-2 text-read leading-relaxed"><Markdown text={item.text} space={space} /></Row>
            );
          case "plan":
            return item.id === pinned ? null : (
              <Row key={item.id} className="py-1">
                <div className="-mx-1.5">
                  <Fold icon={<ListTodo />} title={`Plan: ${item.entries.filter((e) => e.status === "completed").length} of ${item.entries.length} done`}>
                    <Plan item={item} />
                  </Fold>
                </div>
              </Row>
            );
          case "notice":
            return (
              <Row key={item.id} mark={item.tone === "error" ? "fail" : undefined} line={over && index === shown.length - 1 ? "end" : "full"} className="py-3 [--at:32px]">
              <p role={item.tone === "error" ? "alert" : undefined}
                className={cn("whitespace-pre-wrap break-words rounded-md px-3.5 py-2.5 text-body",
                  item.tone === "error" ? "bg-destructive/10 text-destructive" : "bg-field text-muted-foreground")}>
                {item.text}
                {/* Only as the last thing said: later it would undo newer work too. */}
                {item.snapshot && index === shown.length - 1 && (
                  <button type="button" className="ml-2 rounded-sm text-primary hover:underline"
                    onClick={() => void act(api.rewind(session, item.id)).then(filesChanged)}>Undo</button>
                )}
                {item.resets !== undefined && !working && !shown.slice(index).some((later) => later.kind === "item" && later.item.kind === "user") && <GoOn chat={session} resets={item.resets} />}
                {!working && item.id === lastNotice && <Retry notice={item} message={failed} chat={session} space={space} workflow={!!workflowOf(failed?.to)}
                  stopped={item.tone === "error" && !workflowOf(asked?.to) && !shown.slice(index).some((later) => later.kind === "item" && later.item.kind === "user")} />}
              </p>
              </Row>
            );
          case "turn_end":
            return <TurnEnd key={item.id} item={item} space={space} session={session} parent={parent} busy={working} last={over && index === shown.length - 1} makes={asked?.makes} />;
          default:
            return null;
        }
      })}
    </>
  );
});
