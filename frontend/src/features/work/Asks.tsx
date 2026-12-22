import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { create } from "zustand";
import { MessageCircleQuestion, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { act, workflowOf } from "./actions";
import { api } from "./api";
import { Row } from "./Line";
import { Markdown } from "./Markdown";
import { Output, StepBody } from "./Steps";
import type { AskItem, ChatDetail, FormField, FormItem, FormValue, Item, ToolItem } from "./types";
import { IconButton, isTouch, isWriting, useStray } from "./ui";
import { Effects, useReview } from "./WorkflowForm";

/** What an agent waits for, the first asked first. */
export const waiting = (items: Item[]) =>
  items.filter((item): item is AskItem | FormItem => (item.kind === "ask" || item.kind === "form") && item.answer === null);

/** The first thing a flow waits for the person to say, if any. */
export function Asks({ chat, items, focused, from }: {
  chat: ChatDetail; items: Item[]; focused: boolean;
  /** The name of the subflow that asks, when it shows in another flow. */
  from?: string;
}) {
  const [first, ...rest] = waiting(items);
  if (chat.held ? !chat.queue.length : !first) return null;
  const props = { more: rest.length, session: chat.id, focused, from };
  return (
    <Row mark="ask" line="half" className="flex min-h-0 pb-2 [--at:26px]">
      {chat.held ? <Held chat={chat} focused={focused} from={from} />
        : first.kind === "ask" ? <Ask key={first.id} ask={first} items={items} {...props} />
        : first.url ? <Page key={first.id} form={first} url={first.url} {...props} />
        : <Form key={first.id} form={first} {...props} />}
    </Row>
  );
}

/** Go to the box of a flow, to write what comes next. */
const toComposer = (flow: string) => document.querySelector<HTMLElement>(`[data-composer="${flow}"] textarea`)?.focus();

// It gives way when a phone's keyboard leaves little room.
const card = "min-w-0 flex-1 overflow-y-auto rounded-md bg-ask p-4 outline-none";
/** The answers stay in view below a long question. */
export const answers = "sticky -bottom-4 -mx-4 -mb-4 mt-2 flex flex-wrap items-center gap-2 bg-ask px-4 pb-4 pt-3";
const answerButton = "h-auto min-h-9 whitespace-normal py-1.5 text-left text-body pointer-coarse:min-h-11";
const From = ({ name }: { name?: string }) => (name ? <p className="mb-1 truncate text-label font-medium text-muted-foreground">{name}</p> : null);
const More = ({ count }: { count: number }) => (
  count > 0 ? <p className="mt-2 text-label text-muted-foreground">{count} more after this one.</p> : null
);

/** The number a key press stands for, when it is meant for the card itself. */
function numberKey(event: KeyboardEvent): number | null {
  if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest("input, textarea")) return null;
  return /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : null;
}

const ORDER = { allow_once: 0, allow_always: 1, reject_once: 2, reject_always: 3 };

/** Give a new question the keys, unless they belong to a text that someone is writing. */
function useFocus(box: RefObject<HTMLElement | null>, focused: boolean, inner?: string) {
  useEffect(() => {
    if (!focused || isWriting()) return;
    ((inner && box.current?.querySelector<HTMLElement>(inner)) || box.current)?.focus({ preventScroll: true });
  }, [box, focused, inner]);
}

/** Answers that are not sent yet, by question, for when its pane is closed or drawn again. */
const useGiven = create<Record<string, Record<string, FormValue>>>(() => ({}));

/** The agent waits for permission. Number keys answer while the message box is empty. */
function Ask({ ask, more, items, session, focused, from }: {
  ask: AskItem; more: number; items: Item[]; session: string; focused: boolean; from?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState(false);
  const tool = items.find((item): item is ToolItem => item.kind === "tool" && item.id === ask.call);
  // Agents that put the whole command in the title do not send it again.
  const command = tool?.command ?? (ask.toolKind === "execute" ? ask.title : undefined);
  const options = [...ask.options].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  useFocus(box, focused);
  const stray = useStray();
  const answer = async (option: AskItem["options"][number]) => {
    setSent(true);
    // Right away: a phone opens its keyboard only while it handles the tap.
    if (option.kind === "reject_once" && /\b(tell|instead)\b/i.test(option.name)) toComposer(session);
    if (!(await act(api.answer(session, ask.id, option.id).then(() => true)))) setSent(false);
  };
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={`The agent asks: ${ask.title}`}
      onKeyDown={(e) => {
        const option = options[numberKey(e) ?? -1];
        if (option && !sent) { e.preventDefault(); void answer(option); }
      }}
      className={card}
    >
      <From name={from} />
      <p className="mb-2 break-words font-display text-base font-semibold leading-5">
        {command ? "Run this command?" : tool?.patch ? "Make this edit?" : ask.title}
      </p>
      {(command || tool?.patch || tool?.text) && (
        <StepBody step={{ title: ask.title, ...tool, command }} />
      )}
      <div className={answers}>
        {options.map((option, index) => (
          <Button key={option.id} type="button" size="sm" disabled={sent}
            variant={index === 0 ? "default" : "outline"} className={answerButton}
            onClick={() => { if (!stray()) void answer(option); }}>
            <kbd aria-hidden className="text-micro opacity-70 pointer-coarse:hidden">{index + 1}</kbd>
            {option.name}
          </Button>
        ))}
      </div>
      <More count={more} />
    </div>
  );
}

/** An agent wants to run a workflow, which does more than the agent may do on its own. */
function Held({ chat, focused, from }: { chat: ChatDetail; focused: boolean; from?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState(false);
  const stray = useStray();
  const message = chat.queue[0];
  // What the person reads here is what runs. One that changes after this is refused.
  const read = useReview(chat.space, workflowOf(chat.harness), chat.state);
  useFocus(box, focused);
  if (!message) return null;
  const decide = async (run: boolean) => {
    setSent(true);
    const done = await act((run ? api.resumeQueue(chat.id, read?.review?.digest) : api.unqueue(chat.id, message.id)).then(() => true));
    if (!done) setSent(false);
  };
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label="The agent wants to run a workflow" className={card}
      onKeyDown={(e) => {
        const key = numberKey(e);
        if (!sent && (key === 1 || (key === 0 && read?.review))) { e.preventDefault(); void decide(key === 0); }
      }}>
      <From name={from} />
      <p className="font-display text-base font-semibold leading-5">Run the workflow {workflowOf(chat.harness)}?</p>
      <p className="mt-0.5 text-body text-muted-foreground">An agent wants to start it. Its steps run without asking you.</p>
      {(message.text || Object.keys(message.inputs ?? {}).length > 0) && (
        <div className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-sm bg-muted px-3 py-2 text-body">
          {message.text}
          {Object.entries(message.inputs ?? {}).map(([name, value]) => (
            <p key={name}><span className="text-muted-foreground">{name}</span> {value}</p>
          ))}
        </div>
      )}
      {read?.review && (
        <details className="mt-2 text-body" open={!isTouch()}>
          <summary className="cursor-pointer text-muted-foreground pointer-coarse:py-2.5">What it may do</summary>
          <div className="mt-1.5 max-h-48 overflow-y-auto"><Effects review={read.review} space={chat.space} /></div>
        </details>
      )}
      {read?.error && <p role="alert" className="mt-2 text-body text-destructive">{read.error}</p>}
      <div className={answers}>
        <Button type="button" size="sm" className={answerButton} disabled={sent || !read?.review} onClick={() => { if (!stray()) void decide(true); }}>Run it</Button>
        <Button type="button" size="sm" variant="outline" className={answerButton} disabled={sent} onClick={() => void decide(false)}>Do not run it</Button>
      </div>
    </div>
  );
}

/** The agent wants the person to open a page, such as one to sign in. */
function Page({ form, url, more, session, focused, from }: {
  form: FormItem; url: string; more: number; session: string; focused: boolean; from?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState(false);
  useFocus(box, focused);
  const send = async (answer: [string, FormValue][]) => {
    setSent(true);
    if (!(await act(api.fillForm(session, form.id, answer).then(() => true)))) setSent(false);
  };
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label="The agent asks you to open a page" className={card}>
      <From name={from} />
      <p className="select-text whitespace-pre-wrap break-words text-base font-semibold leading-5">{form.text || "Open this page?"}</p>
      <p className="mt-0.5 break-all text-body text-muted-foreground">{url}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button asChild size="sm" className={answerButton}>
          <a href={url} target="_blank" rel="noreferrer" onClick={() => void send([["opened", true]])}>Open the page</a>
        </Button>
        <Button type="button" size="sm" variant="ghost" className={answerButton} disabled={sent} onClick={() => void send([])}>Do not open it</Button>
      </div>
      <More count={more} />
    </div>
  );
}

const filled = (value: FormValue | undefined) => value !== undefined && value !== "" && !(Array.isArray(value) && !value.length);
/** Agents send a long question, a short name for it, or both. */
const asked = ({ text, label, id }: FormField) => ({ main: text || label || id, small: text && label && label !== text ? label : "" });

/** Questions from the agent. One question with ready answers takes one click. */
function Form({ form, more, session, focused, from }: {
  form: FormItem; more: number; session: string; focused: boolean; from?: string;
}) {
  const box = useRef<HTMLFormElement>(null);
  const [sent, setSent] = useState(false);
  const usual = useMemo((): Record<string, FormValue> =>
    Object.fromEntries(form.fields.flatMap((field) => (field.default === null ? [] : [[field.id, field.default]]))), [form.fields]);
  const values = useGiven((s) => s[form.id]) ?? usual;
  const questions = form.fields.filter((field) => !field.of);
  const noteOf = (field: FormField) => form.fields.find((other) => other.of === field.id);
  const [only] = questions;
  const quick = questions.length === 1 && only.type === "choice" && !only.options.some((option) => option.preview);
  // On a phone a field in focus would open the keyboard over the question.
  useFocus(box, focused, quick || isTouch() ? undefined : "input, textarea");

  const send = async (answer: Record<string, FormValue>) => {
    setSent(true);
    const given = Object.entries(answer).filter(([, value]) => filled(value));
    if (await act(api.fillForm(session, form.id, given).then(() => true))) useGiven.setState(({ [form.id]: _, ...rest }) => rest, true);
    else setSent(false);
  };
  const [adding, setAdding] = useState(0);  // Files on their way into an answer.
  const onAdding = (more: 1 | -1) => setAdding((now) => now + more);
  const set = (field: FormField, value: FormValue) => {
    // As it is now: a file may arrive long after its field was drawn.
    const next = { ...(useGiven.getState()[form.id] ?? usual), [field.id]: value };
    // Own words take the place of a ready answer, and the other way round.
    const note = noteOf(field);
    if (note && field.type === "choice") delete next[note.id];
    if (field.of && form.fields.find((f) => f.id === field.of)?.type === "choice" && value) delete next[field.of];
    useGiven.setState({ [form.id]: next });
    if (quick && field === only) void send(next);
  };
  const open = questions.filter((field) => field.required && !filled(values[field.id]) && !filled(values[noteOf(field)?.id ?? ""]));
  const some = Object.values(values).some(filled);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (some && !open.length && !sent && !adding) void send(values);
  };
  const showSend = !quick || filled(values[noteOf(only)?.id ?? ""]);
  return (
    <form ref={box} tabIndex={-1} onSubmit={submit} aria-label="Questions from the agent" className={cn(card, "max-h-[60vh]")}
      onKeyDown={(e) => {
        const option = quick ? only.options[numberKey(e) ?? -1] : undefined;
        if (option && !sent) { e.preventDefault(); set(only, option.value); }
      }}>
      <From name={from} />
      {form.text && form.text !== asked(only ?? form.fields[0]).main && <div className="mb-3 text-sm"><Markdown text={form.text} /></div>}
      <div className="grid gap-4">
        {questions.map((field) => {
          const note = noteOf(field);
          return (
            <fieldset key={field.id} disabled={sent} className="min-w-0">
              <legend className="mb-2 break-words text-base font-semibold leading-snug">
                {asked(field).small && <span className="mr-2 text-label font-normal text-muted-foreground">{asked(field).small}</span>}
                {asked(field).main}
              </legend>
              <Answers field={field} value={values[field.id]} onValue={(value) => set(field, value)} onAdding={onAdding} numbered={quick} />
              {note && (
                <Words className="mt-1.5" value={String(values[note.id] ?? "")} onValue={(value) => set(note, value)} onAdding={onAdding}
                  label={`Your own answer: ${asked(field).main}`} placeholder={field.options.length ? "Something else" : "Add a note"} />
              )}
            </fieldset>
          );
        })}
      </div>
      <div className={answers}>
        {showSend && (
          <Button type="submit" size="sm" className={answerButton} disabled={sent || !some || open.length > 0 || adding > 0}
            title={open.length ? `Answer “${asked(open[0]).main}” first` : undefined}>Send</Button>
        )}
        <Button type="button" size="sm" variant="ghost" className={answerButton} disabled={sent} onClick={() => void send({})}>
          {questions.length === 1 ? "Skip the question" : "Skip the questions"}
        </Button>
        {showSend && some && open.length > 0 && <span className="min-w-0 text-label text-muted-foreground">Still open: {asked(open[0]).main}</span>}
      </div>
      <More count={more} />
    </form>
  );
}

/** The person's own words. A file they add becomes its path, for the agent to read it. */
function Words({ value, onValue, onAdding, label, placeholder, className }: {
  value: string; onValue: (value: string) => void; onAdding: (more: 1 | -1) => void; label: string; placeholder?: string; className?: string;
}) {
  const chooser = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const latest = useRef(value);
  latest.current = value;
  const add = async (files: File[]) => {
    setAdding(true);
    onAdding(1);
    const kept = await Promise.all(files.map((file) => act(api.attach(file))));
    setAdding(false);
    const paths = kept.flatMap((file) => (file ? [file.path] : []));
    if (paths.length) onValue([latest.current.trim(), ...paths].filter(Boolean).join(" "));
    onAdding(-1);
  };
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Input value={value} onChange={(e) => onValue(e.target.value)} aria-label={label} placeholder={adding ? "Adding the file…" : placeholder} autoComplete="off"
        onPaste={(e) => {
          if (!e.clipboardData.files.length || e.clipboardData.getData("text/plain")) return;
          e.preventDefault();
          void add([...e.clipboardData.files]);
        }} />
      <input ref={chooser} type="file" multiple hidden onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
      <IconButton label="Add a file to this answer" disabled={adding} onClick={() => chooser.current?.click()}><Paperclip /></IconButton>
    </div>
  );
}

function Answers({ field, value, onValue, onAdding, numbered }: {
  field: FormField; value: FormValue | undefined; onValue: (value: FormValue) => void; onAdding: (more: 1 | -1) => void; numbered: boolean;
}): ReactNode {
  if (field.type === "boolean") {
    return (
      <label className="flex min-h-9 items-center gap-2 text-body">
        <input type="checkbox" checked={value === true} onChange={(e) => onValue(e.target.checked)} className="accent-primary" /> Yes
      </label>
    );
  }
  if (field.type === "string" && !field.secret) {
    return <Words label={asked(field).main} value={String(value ?? "")} onValue={onValue} onAdding={onAdding} />;
  }
  if (field.type !== "choice" && field.type !== "choices") {
    return (
      <Input aria-label={asked(field).main} value={String(value ?? "")} onChange={(e) => onValue(e.target.value)}
        type={field.secret ? "password" : "text"} inputMode={field.type === "string" ? undefined : "decimal"} autoComplete="off" />
    );
  }
  const many = field.type === "choices";
  const chosen = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const preview = field.options.find((option) => option.preview && chosen.includes(option.value))?.preview;
  return (
    <>
      <div className="grid gap-1.5" role={many ? "group" : "radiogroup"} aria-label={asked(field).main}>
        {field.options.map((option, index) => {
          const on = chosen.includes(option.value);
          return (
            <button key={option.value} type="button" role={many ? "checkbox" : "radio"} aria-checked={on}
              onClick={() => onValue(many ? (on ? chosen.filter((v) => v !== option.value) as string[] : [...chosen as string[], option.value]) : option.value)}
              className="flex min-h-9 w-full items-start gap-2.5 rounded-sm border border-border-strong/60 bg-background px-3 py-1.5 text-left text-body transition-colors hover:border-border-strong hover:bg-muted disabled:opacity-60 aria-checked:border-primary aria-checked:bg-accent pointer-coarse:min-h-11 pointer-coarse:py-2.5">
              {numbered
                ? <kbd aria-hidden className="mt-0.5 text-micro text-muted-foreground">{index + 1}</kbd>
                : <span aria-hidden className={cn("mt-1 size-3 shrink-0 border border-border-strong", many ? "rounded-[2px]" : "rounded-full", on && "border-primary bg-primary")} />}
              <span className="min-w-0">
                <span className="block break-words">{option.name}</span>
                {option.about && <span className="block break-words text-label text-muted-foreground">{option.about}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {preview && <div className="mt-1.5"><Output>{preview}</Output></div>}
    </>
  );
}

/** Questions that were answered, as the transcript keeps them. */
export function Answered({ form }: { form: FormItem }) {
  if (form.url) {
    // What it says may hold a code that the page asks for next.
    return (
      <p className="my-3 whitespace-pre-wrap break-words rounded-md bg-field px-3.5 py-2.5 text-body">
        {form.text} {form.answer?.length
          ? <a href={form.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">Open the page again</a>
          : <span className="text-muted-foreground">You did not open the page.</span>}
      </p>
    );
  }
  const answers = new Map(form.answer);
  const said = (field: FormField): string => {
    const value = answers.get(field.id);
    const name = (one: FormValue) => field.options.find((option) => option.value === one)?.name ?? String(one);
    return value === undefined ? "" : value === true ? "Yes" : value === false ? "No" : Array.isArray(value) ? value.map(name).join(", ") : name(value);
  };
  return (
    <div className="my-3 flex gap-2.5 rounded-md bg-field px-3.5 py-2.5 text-body">
      <MessageCircleQuestion className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      {!answers.size ? <p className="text-muted-foreground">You skipped the agent's questions.</p> : (
        <dl className="grid min-w-0 gap-1.5">
          {form.fields.filter((field) => !field.of).map((field) => {
            const note = form.fields.find((other) => other.of === field.id);
            const text = [said(field), note ? said(note) : ""].filter(Boolean).join(". ");
            return (
              <div key={field.id}>
                <dt className="break-words text-muted-foreground">{asked(field).main}</dt>
                <dd className="whitespace-pre-wrap break-words">{text || "No answer"}</dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
}
