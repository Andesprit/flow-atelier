import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Columns2, FileSymlink, Space, Undo2 } from "lucide-react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { cn } from "@/lib/cn";
import { chatFor, commentOn, commentsIn, discard, open, openFile, useDrafts, usePrefs, viewOf } from "./actions";
import { api, reason, type DiffQuery } from "./api";
import { useData } from "./data";
import { DiffView } from "./DiffView";
import type { TurnRef } from "./layout";
import { plural } from "./Steps";
import { useWork } from "./store";
import { follow, nameAt } from "./Places";
import { Picture, shownAs } from "./Shown";
import type { ChangedFile, Changes, Scope, Session } from "./types";
import { Counts, IconButton } from "./ui";

export const SCOPES: Record<Scope, string> = {
  uncommitted: "Not committed",
  branch: "Whole branch",
};

/** The files a person has read, each with what it looked like then. A file that changes again counts as new. */
const useViewed = create<{ viewed: Record<string, string> }>()(
  persist((): { viewed: Record<string, string> } => ({ viewed: {} }), { name: "atelier.work.viewed", version: 1 }),
);
const MOST_VIEWED = 2000;
const view = (key: string, look: string | null) => useViewed.setState(({ viewed: { [key]: _, ...rest } }) => ({
  viewed: Object.fromEntries(Object.entries(look === null ? rest : { ...rest, [key]: look }).slice(-MOST_VIEWED)),
}));
const looks = (file: ChangedFile) => `${file.status} ${file.added} ${file.removed} ${file.edited ?? ""}`;

/** What changed in one repository, read again whenever files may have changed. */
export function useChanges(space: string, repo: string, scope: Scope, on = true) {
  const stamp = useData((s) => s.stamp);
  const [state, setState] = useState<{ key: string; changes?: Changes; error?: string }>();
  const key = `${space}\n${repo}\n${scope}`;
  useEffect(() => {
    if (!on) return;
    let active = true;
    const read = () => {
      if (document.hidden) return;
      api.changes(space, repo, scope).then(
        // The same answer keeps its identity, so nothing below it redraws.
        (changes) => active && setState((was) =>
          was?.key === key && !was.error && JSON.stringify(was.changes) === JSON.stringify(changes) ? was : { key, changes }),
        // What was read before stays: someone may be writing about it.
        (error) => active && setState((was) => ({ key, changes: was?.key === key ? was.changes : undefined, error: reason(error) })),
      );
    };
    read();
    const timer = setInterval(read, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [space, repo, scope, key, stamp, on]);
  return state?.key === key ? state : undefined;
}

export function ChangesPane({ space, repo, scope = "uncommitted", path, stamp, turn, visible }: {
  space: string; repo: string; scope?: Scope; path?: string; stamp?: number; turn?: TurnRef; visible: boolean;
}) {
  const live = useChanges(space, repo, scope, visible && !turn);
  const { sideBySide, whitespace } = usePrefs();
  const list = useRef<HTMLDivElement>(null);
  const files = turn?.files ?? live?.changes?.files;
  const count = files?.length ?? 0;
  const from = `${space}\n${repo}\n${turn?.after ?? scope}\n`;
  const read = useViewed((s) => (files ?? []).filter((file) => s.viewed[from + file.path] === looks(file)).length);

  useEffect(() => {
    if (!path || !count) return;
    const target = [...(list.current?.children ?? [])].find((el) => (el as HTMLElement).dataset.path === path);
    target?.scrollIntoView({ block: "start" });
  }, [path, stamp, count > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border pl-3 pr-1 text-body pointer-coarse:h-12">
        <span className="min-w-0 flex-1 truncate">
          {turn ? turn.title : SCOPES[scope]}
          {repo && !turn && <span className="text-muted-foreground"> in {repo}</span>}
          {files && <span className="text-muted-foreground"> · {count} file{count === 1 ? "" : "s"}{read > 0 && `, ${read === count ? "all" : read} viewed`}</span>}
        </span>
        <Comments space={space} />
        <IconButton label="Leave out changes in spaces" aria-pressed={!whitespace}
          onClick={() => usePrefs.setState({ whitespace: !whitespace })}><Space /></IconButton>
        <IconButton label="Old and new side by side" aria-pressed={sideBySide}
          onClick={() => usePrefs.setState({ sideBySide: !sideBySide })}><Columns2 /></IconButton>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto">
        {live?.error && !files && <p role="alert" className="p-4 text-body text-destructive">{live.error}</p>}
        {!files && !live?.error && <p role="status" className="p-4 text-body text-muted-foreground">Reading changes…</p>}
        {files && !count && <p className="p-4 text-body text-muted-foreground">Nothing has changed.</p>}
        {files?.map((file) => (
          <FileDiff key={file.path} id={from + file.path} file={file} space={space} repo={repo} scope={scope}
            before={turn?.before} after={turn?.after} sideBySide={sideBySide} whitespace={whitespace} />
        ))}
      </div>
    </div>
  );
}

/** The way to the flow whose next message has the comments that were made here. */
function Comments({ space }: { space: string }) {
  const sessions = useWork((s) => s.sessions);
  const flows = useDrafts((s) => commentsIn(s.drafts).map((one) => one.flow).join());
  const all = flows.split(",");
  const to = sessions.find((s) => s.space === space && all.includes(s.id));
  if (!to) return null;
  return (
    <button type="button" onClick={() => open(space, viewOf(to))} title={`In your next message to “${to.title}”`}
      className="min-h-7 shrink-0 rounded-sm px-1.5 text-primary hover:bg-muted pointer-coarse:min-h-11">
      {plural(all.filter((id) => id === to.id).length, "comment")} to send
    </button>
  );
}

const STATUS: Record<string, string> = { A: "New", D: "Deleted", R: "Renamed", M: "Changed", "?": "New", U: "Conflict" };

const FileDiff = memo(function FileDiff({ id, file, space, repo, scope, before, after, sideBySide, whitespace }: {
  id: string; file: ChangedFile; space: string; repo: string; scope: Scope; before?: string; after?: string; sideBySide: boolean; whitespace: boolean;
}) {
  const box = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const viewed = useViewed((s) => s.viewed[id] === looks(file));
  const [opened, setOpened] = useState(!viewed);
  // One that changed after it was viewed opens again.
  const was = useRef(viewed);
  useEffect(() => {
    if (was.current && !viewed) setOpened(true);
    was.current = viewed;
  }, [viewed]);
  const [patch, setPatch] = useState<string>();
  const [error, setError] = useState("");
  const inSpace = repo && repo !== "." ? `${repo}/${file.path}` : file.path;

  // Only read what comes near the screen: a branch can change hundreds of files.
  useEffect(() => {
    const watcher = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && setNear(true), { rootMargin: "600px" },
    );
    if (box.current) watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);
  const wanted = near && opened;
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    const query: DiffQuery = before
      ? { space, repo, path: file.path, old_path: file.oldPath, before, after, whitespace }
      : { space, repo, path: file.path, old_path: file.oldPath, scope, whitespace };
    api.diff(query).then(
      (read) => { if (active) { setPatch(read.patch); setError(""); } },
      (caught) => active && setError(reason(caught)),
    );
    return () => { active = false; };
  }, [wanted, file.path, file.oldPath, file.edited, file.added, file.removed, space, repo, scope, before, after, whitespace]);

  const onComment = useMemo(() => (line: number, code: string, text: string, to?: Session) =>
    void commentOn(space, inSpace, line, code, text, to), [space, inSpace]);
  // As text, so that only a change here draws this file again.
  const comments = useDrafts((s) => JSON.stringify(commentsIn(s.drafts).filter(({ path }) => path === inSpace)));
  const said = useMemo(() => new Map((JSON.parse(comments) as ReturnType<typeof commentsIn>).map((one) => [`${one.line} ${one.code}`, one.said])), [comments]);

  const to = useCallback(() => chatFor(space), [space]);

  return (
    <section ref={box} data-path={file.path} className="border-b border-border">
      <header className="group/file sticky top-0 z-[1] flex min-h-9 items-center gap-2 border-b border-border/60 bg-card pl-2 pr-1 text-body">
        <button type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", opened && "rotate-90")} />
          <span className="truncate font-mono text-label" title={file.path}>
            {file.oldPath && <span className="text-muted-foreground">{file.oldPath} → </span>}{file.path}
          </span>
          {STATUS[file.status] !== "Changed" && (
            <span className="shrink-0 text-label text-muted-foreground">{STATUS[file.status] ?? file.status}</span>
          )}
          <Counts added={file.added} removed={file.removed} />
        </button>
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 text-label text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:px-2.5">
          <input type="checkbox" checked={viewed} aria-label={`Viewed ${file.path}`} className="accent-primary"
            onChange={(e) => {
              setOpened(!e.target.checked);
              view(id, e.target.checked ? looks(file) : null);
              // What comes after it would otherwise jump up past the reader.
              if (e.target.checked) box.current?.scrollIntoView({ block: "nearest" });
            }} />
          <span className="max-sm:hidden">Viewed</span>
        </label>
        {!before && scope === "uncommitted" && (
          <IconButton label="Discard these changes" onClick={() => void discard(space, repo, file)}><Undo2 /></IconButton>
        )}
        {file.status !== "D" && (
          <IconButton label="Open file" onClick={() => openFile(space, inSpace)}><FileSymlink /></IconButton>
        )}
      </header>
      {/* A click with the key of shortcuts follows a name, as in the editor. */}
      {opened && <div onClick={(e) => {
        const name = (e.target as HTMLElement).closest("code") && nameAt(e);
        if (name) void follow(space, name, inSpace, 0);
      }}>{error ? (
        <p role="alert" className="px-3 py-2 text-body text-destructive">{error}</p>
      ) : patch === undefined ? (
        <div className="h-24" />
      ) : (
        <>
          <DiffView patch={patch} path={file.path} sideBySide={sideBySide} onComment={onComment} to={to} said={said} />
          {file.status !== "D" && !after && shownAs(file.path) === "picture" && (
            <div className="px-3 py-2"><Picture src={api.raw(space, inSpace, String(file.edited ?? ""))} alt={file.path} className="max-h-80" /></div>
          )}
        </>
      )}</div>}
    </section>
  );
});
