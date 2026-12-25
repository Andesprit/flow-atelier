import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { parseDiff, type DiffLine, type Hunk } from "./diff";
import { colour, type CodeLine } from "./highlight";
import { Line } from "./Markdown";
import type { Session } from "./types";
import { isMac, isTouch } from "./ui";

type Colours = Map<DiffLine, CodeLine>;

async function colourHunks(hunks: Hunk[], path: string): Promise<Colours> {
  const colours: Colours = new Map();
  // Each side is coloured as its own text, so a removed line cannot break an added one.
  for (const skip of ["del", "add"] as const) {
    for (const hunk of hunks) {
      const lines = hunk.lines.filter((line) => line.kind !== skip);
      const done = await colour(lines.map((line) => line.text).join("\n"), path);
      lines.forEach((line, index) => done[index] && colours.set(line, done[index]));
    }
  }
  return colours;
}

/** Put removed lines next to the lines that replaced them. */
export function pairs(lines: DiffLine[]): [DiffLine | null, DiffLine | null][] {
  const rows: [DiffLine | null, DiffLine | null][] = [];
  let index = 0;
  while (index < lines.length) {
    if (lines[index].kind === "same") {
      rows.push([lines[index], lines[index]]);
      index += 1;
      continue;
    }
    const gone: DiffLine[] = [];
    const come: DiffLine[] = [];
    while (index < lines.length && lines[index].kind !== "same") {
      (lines[index].kind === "del" ? gone : come).push(lines[index]);
      index += 1;
    }
    for (let at = 0; at < Math.max(gone.length, come.length); at += 1) {
      rows.push([gone[at] ?? null, come[at] ?? null]);
    }
  }
  return rows;
}

const TONE = {
  same: "",
  add: "bg-ok/12",
  del: "bg-destructive/12",
};
const FIRST_LINES = 1500;

interface Props {
  patch: string;
  path: string;
  sideBySide?: boolean;
  /** Offers a comment on each line, sent with the line it is about. */
  onComment?: (line: number, code: string, text: string, to?: Session) => void;
  /** The comments that wait to be sent, by the line's number and text. */
  said?: Map<string, string>;
  /** Says which flow gets a comment that begins now. */
  to?: () => Session | undefined;
}

export const DiffView = memo(function DiffView({ patch, path, sideBySide, onComment, to, said }: Props) {
  const diff = useMemo(() => parseDiff(patch), [patch]);
  const [all, setAll] = useState(false);
  const [colours, setColours] = useState<Colours>();
  // By its number, so that it stays when the file changes around it.
  const [commenting, setCommenting] = useState<{ old: number | null; new: number | null; text: string; to?: Session } | null>(null);
  const isAt = (line: DiffLine) => !!commenting && (line.new ? line.new === commenting.new : line.old === commenting.old && !commenting.new);

  const total = diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  const shown = useMemo(() => {
    if (all || total <= FIRST_LINES) return diff.hunks;
    let left = FIRST_LINES;
    return diff.hunks.flatMap((hunk) => {
      if (left <= 0) return [];
      const lines = hunk.lines.slice(0, left);
      left -= lines.length;
      return [{ ...hunk, lines }];
    });
  }, [diff, all, total]);

  useEffect(() => {
    let active = true;
    colourHunks(shown, path).then((done) => active && setColours(done), () => {});
    return () => { active = false; };
  }, [shown, path]);

  const written = !!commenting?.text.trim();
  // What is written already goes along to another line.
  const comment = (line: DiffLine) => setCommenting((was) =>
    isAt(line) ? (written ? was : null) : { to: to?.(), text: "", ...was, old: line.old, new: line.new });
  // The numbers are too small for a finger, so there the whole line does it.
  const tap = (line: DiffLine) => (onComment && isTouch() ? () => { if (!written && !window.getSelection()?.toString()) comment(line); } : undefined);
  const text = (line: DiffLine) => <Line pieces={colours?.get(line) ?? [{ text: line.text, cls: "" }]} />;
  const number = (line: DiffLine | null, side: "old" | "new") => {
    const value = line?.[side];
    const tone = line ? TONE[line.kind] : "bg-muted/30";
    if (!line || !value || !onComment) {
      return <span className={cn("select-none px-2 text-right text-muted-foreground/70", tone)}>{value}</span>;
    }
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Comment on line ${value}`}
        title="Comment to the agent"
        onClick={() => comment(line)}
        className={cn("select-none px-2 text-right text-muted-foreground/70 hover:bg-primary hover:text-primary-foreground", tone)}
      >
        {value}
      </button>
    );
  };
  const form = (line: DiffLine | null) =>
    line && commenting && isAt(line) && onComment && (
      <CommentBox
        to={commenting.to?.title}
        text={commenting.text}
        onText={(text) => setCommenting({ ...commenting, text })}
        onCancel={() => setCommenting(null)}
        onSend={(comment) => {
          setCommenting(null);
          onComment(line.new ?? line.old ?? 0, line.text, comment, commenting.to);
        }}
      />
    );

  const saidOf = (line: DiffLine | null) => line && said?.get(`${line.new ?? line.old} ${line.text.trim()}`);
  const note = (text?: string | null) => text && (
    <p className="sticky left-0 my-1 w-[min(36rem,100cqi)] whitespace-pre-wrap break-words border-l-2 border-primary bg-card px-2 py-1 font-sans text-body">{text}</p>
  );

  return (
    <div className="font-mono text-label leading-[1.55]">
      {diff.notes.map((note) => (
        <p key={note} className="px-3 py-1.5 text-muted-foreground">{note}</p>
      ))}
      {!diff.hunks.length && !diff.notes.length && (
        <p className="px-3 py-2 text-muted-foreground">No text changed.</p>
      )}
      {shown.map((hunk, index) => (
        <div key={index} className="@container overflow-x-auto [scrollbar-width:thin]">
          {(index > 0 || hunk.heading) && (
            <p className="sticky left-0 truncate border-y border-border/60 bg-muted/40 px-3 py-0.5 text-micro text-muted-foreground">
              {hunk.heading || "⋯"}
            </p>
          )}
          {sideBySide ? (
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
              {pairs(hunk.lines).map(([left, right], at) => (
                <Fragment key={at}>
                  {number(left, "old")}
                  <code className={cn("whitespace-pre-wrap break-all pr-2", left ? left.kind === "del" && TONE.del : "bg-muted/30")}>
                    {left && text(left)}
                  </code>
                  {number(right, "new")}
                  <code className={cn("whitespace-pre-wrap break-all border-l border-border/60 pl-2 pr-2", right ? right.kind === "add" && TONE.add : "bg-muted/30")}>
                    {right && text(right)}
                  </code>
                  {(saidOf(left) || saidOf(right)) && <div className="col-span-4">{note(saidOf(left) || saidOf(right))}</div>}
                  {(form(left) || (right !== left && form(right))) && (
                    <div className="col-span-4">{form(left) || form(right)}</div>
                  )}
                </Fragment>
              ))}
            </div>
          ) : (
            <div className="grid min-w-max grid-cols-[auto_auto_auto_1fr]">
              {hunk.lines.map((line, at) => (
                <Fragment key={at}>
                  {number(line, "old")}
                  {number(line, "new")}
                  <span aria-hidden className={cn("w-4 select-none text-center", TONE[line.kind], line.kind === "add" ? "text-ok" : "text-destructive")}>
                    {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
                  </span>
                  <code onClick={tap(line)} className={cn("whitespace-pre pr-4", TONE[line.kind])}>{text(line)}</code>
                  {saidOf(line) && <div className="col-span-4">{note(saidOf(line))}</div>}
                  {isAt(line) && <div className="col-span-4">{form(line)}</div>}
                </Fragment>
              ))}
            </div>
          )}
        </div>
      ))}
      {!all && total > FIRST_LINES && (
        <Button type="button" variant="ghost" size="sm" className="m-2" onClick={() => setAll(true)}>
          Show all {total.toLocaleString()} lines
        </Button>
      )}
    </div>
  );
});

function CommentBox({ text, to, onText, onSend, onCancel }: {
  text: string; to?: string; onText: (text: string) => void; onSend: (text: string) => void; onCancel: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <form
      className="sticky left-0 my-1 flex w-[min(36rem,100cqi)] flex-col gap-2 border-l-2 border-primary bg-card p-2 font-sans"
      onSubmit={(e) => { e.preventDefault(); if (text.trim()) onSend(text.trim()); }}
    >
      <textarea
        ref={box}
        rows={2}
        value={text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && (isMac ? e.metaKey : e.ctrlKey) && text.trim()) onSend(text.trim());
        }}
        aria-label="Comment for the agent"
        placeholder="What should the agent change here?"
        className="resize-y rounded-sm border border-border-strong bg-background p-2 text-body outline-none focus:border-primary"
      />
      <div className="flex min-w-0 items-center gap-2">
        <Button type="submit" size="sm" disabled={!text.trim()}>Add to flow</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{to ? `To “${to}”` : "To a new flow"}</span>
      </div>
    </form>
  );
}
