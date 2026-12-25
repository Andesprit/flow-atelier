import { memo, useEffect, useMemo, useState } from "react";
import { ChevronRight, Copy, EllipsisVertical, FilePlus2, MessageSquarePlus, PencilLine, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/cn";
import { act, openFile, tellAgent } from "./actions";
import { api } from "./api";
import { useChanges } from "./ChangesPane";
import { filesChanged, useFiles } from "./data";
import { copyText, fileName, folderOf, IconButton, Menu, openMenu, RenameBox } from "./ui";

export interface Row {
  path: string;
  name: string;
  depth: number;
  folder: boolean;
}

/** The rows of the tree that are on show, folders first. */
export function rows(files: string[], opened: Set<string>): Row[] {
  interface Folder { folders: Map<string, Folder>; files: string[] }
  const top: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    let at = top;
    const parts = file.split("/");
    for (const part of parts.slice(0, -1)) {
      let next = at.folders.get(part);
      if (!next) at.folders.set(part, (next = { folders: new Map(), files: [] }));
      at = next;
    }
    at.files.push(parts[parts.length - 1]);
  }
  const result: Row[] = [];
  const walk = (folder: Folder, prefix: string, depth: number) => {
    for (const [first, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
      // Folders that only hold one folder share a row.
      let name = first;
      let inside = child;
      while (!inside.files.length && inside.folders.size === 1) {
        const [[only, next]] = inside.folders;
        name += `/${only}`;
        inside = next;
      }
      const path = prefix + name;
      result.push({ path, name, depth, folder: true });
      if (opened.has(path)) walk(inside, `${path}/`, depth + 1);
    }
    for (const name of folder.files.sort((a, b) => a.localeCompare(b))) {
      result.push({ path: prefix + name, name, depth, folder: false });
    }
  };
  walk(top, "", 0);
  return result;
}

const LIMIT = 2000;

export function FilesPanel({ space, active }: { space: string; active?: string }) {
  const found = useFiles(space);
  const changes = useChanges(space, "", "uncommitted")?.changes;
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ path: string; fresh: boolean } | null>(null);
  useEffect(() => { setOpened(new Set()); setEditing(null); }, [space]);

  const status = useMemo(() => {
    const marks = new Map<string, string>();
    const prefix = changes?.repo && changes.repo !== "." ? `${changes.repo}/` : "";
    for (const file of changes?.files ?? []) marks.set(prefix + file.path, file.status);
    return marks;
  }, [changes]);
  const shown = useMemo(() => rows(found?.files ?? [], opened), [found, opened]);

  if (!found) return <p role="status" className="p-3 text-body text-muted-foreground">Reading files…</p>;

  const rename = async (from: string, to: string | null, fresh: boolean) => {
    setEditing(null);
    if (!to) return;
    const done = await act(
      (fresh ? api.saveFile(space, to, "", null) : api.moveFile(space, from, to)).then(() => true),
    );
    if (!done) return;
    filesChanged();
    openFile(space, to);
  };
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border pl-3 pr-1 text-body pointer-coarse:h-12">
        <span className="flex-1 text-muted-foreground">{found.files.length.toLocaleString()} files</span>
        <IconButton label="New file" onClick={() => setEditing({ path: active ? `${folderOf(active)}/`.replace(/^\//, "") : "", fresh: true })}><FilePlus2 /></IconButton>
        <IconButton label="Read again" onClick={filesChanged}><RefreshCw /></IconButton>
      </div>
      {editing?.fresh && (
        <div className="p-1.5"><RenameBox label="Path of the new file" value={editing.path} onDone={(to) => void rename("", to, true)} /></div>
      )}
      <div role="tree" aria-label="Files" className="min-h-0 flex-1 overflow-y-auto p-1">
        {shown.slice(0, LIMIT).map((row) => (
          <TreeRow key={row.path} row={row} open={opened.has(row.path)} active={row.path === active} status={status.get(row.path)}
            editing={editing?.path === row.path && !editing.fresh}
            onOpen={() => {
              if (!row.folder) return openFile(space, row.path);
              setOpened((was) => {
                const next = new Set(was);
                if (!next.delete(row.path)) next.add(row.path);
                return next;
              });
            }}
            onRename={(to) => void rename(row.path, to, false)}
            onEdit={() => setEditing({ path: row.path, fresh: false })}
            onTell={() => void tellAgent(space, `@${row.path} `)}
            onDelete={() => {
              if (!window.confirm(`Delete ${row.path}?`)) return;
              void act(api.deleteFile(space, row.path)).then(filesChanged);
            }} />
        ))}
        {(shown.length > LIMIT || found.truncated) && (
          <p className="p-2 text-label text-muted-foreground">Only part of this folder is listed. Search finds the rest.</p>
        )}
      </div>
    </div>
  );
}

const TreeRow = memo(function TreeRow({ row, open, active, status, editing, onOpen, onRename, onEdit, onTell, onDelete }: {
  row: Row; open: boolean; active: boolean; status?: string; editing: boolean;
  onOpen: () => void; onRename: (to: string | null) => void; onEdit: () => void; onTell: () => void; onDelete: () => void;
}) {
  const indent = { paddingLeft: `${row.depth * 12 + (row.folder ? 4 : 20)}px` };
  if (editing) return <div className="flex min-h-7 items-center pr-1" style={indent}><RenameBox label={`New path for ${row.path}`} value={row.path} onDone={onRename} /></div>;
  return (
    <div role="treeitem" aria-selected={active} aria-expanded={row.folder ? open : undefined} onContextMenu={openMenu}
      className="group/row flex items-center rounded-sm hover:bg-muted aria-selected:bg-muted">
      <button type="button" data-row="" onClick={onOpen} style={indent} title={row.path}
        className="flex min-h-6.5 min-w-0 flex-1 items-center gap-1 text-left text-body pointer-coarse:min-h-10">
        {row.folder && <ChevronRight className={cn("size-3 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />}
        <span className={cn("truncate", row.folder && "text-muted-foreground",
          status && (status === "A" || status === "?" ? "text-ok" : status === "U" || status === "D" ? "text-destructive" : "text-warning"))}>{row.name}</span>
      </button>
      {!row.folder && (
        <Menu label={`Actions for ${row.path}`} align="end" className="w-52" items={[
          { label: "Add to flow", icon: <MessageSquarePlus />, onSelect: onTell },
          { label: "Copy path", icon: <Copy />, onSelect: () => void copyText(row.path).then((done) => done && toast.success("Path copied")) },
          { label: "Rename or move", icon: <PencilLine />, onSelect: onEdit },
          { label: "Delete", icon: <Trash2 />, danger: true, onSelect: onDelete },
        ]}>
          <IconButton label={`Actions for ${row.name}`}
            className="size-6 opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100"><EllipsisVertical /></IconButton>
        </Menu>
      )}
    </div>
  );
});

export function SearchPanel({ space }: { space: string }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; hits: { path: string; line: number; text: string }[]; truncated: boolean }>();
  const [error, setError] = useState("");
  const wanted = query.trim();
  useEffect(() => {
    setError("");
    if (wanted.length < 2) return setFound(undefined);
    let active = true;
    const timer = setTimeout(() => {
      api.search(space, wanted).then(
        (read) => active && setFound({ query: wanted, ...read }),
        (caught: Error) => active && setError(caught.message),
      );
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [space, wanted]);
  const files = useMemo(() => {
    const groups = new Map<string, { line: number; text: string }[]>();
    for (const hit of found?.hits ?? []) groups.set(hit.path, [...(groups.get(hit.path) ?? []), hit]);
    return [...groups];
  }, [found]);

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-border p-2">
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search in files" aria-label="Search in files"
          className="h-8 w-full rounded-sm border border-border-strong bg-background px-2 text-body outline-none focus:border-primary pointer-coarse:h-11" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5" aria-live="polite">
        {error && <p role="alert" className="p-2 text-body text-destructive">{error}</p>}
        {found && (
          <p className="px-1.5 pb-1 text-label text-muted-foreground">
            {found.hits.length ? `${found.hits.length}${found.truncated ? "+" : ""} in ${files.length} file${files.length === 1 ? "" : "s"}` : `Nothing contains “${found.query}”.`}
          </p>
        )}
        {files.map(([path, hits]) => (
          <div key={path} className="mb-2">
            <p className="truncate px-1.5 py-1 text-body" title={path}>
              {fileName(path)} <span className="text-label text-muted-foreground">{folderOf(path)}</span>
            </p>
            {hits.map((hit) => (
              <button key={hit.line} type="button" onClick={() => openFile(space, path, hit.line)}
                className="flex min-h-6 w-full gap-2 rounded-sm px-1.5 text-left font-mono text-label hover:bg-muted pointer-coarse:min-h-10 pointer-coarse:items-center">
                <span className="w-8 shrink-0 text-right tabular-nums text-muted-foreground">{hit.line}</span>
                <Hit text={hit.text} query={found!.query} />
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function Hit({ text, query }: { text: string; query: string }) {
  const line = text.trimStart();
  const at = line.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return <span className="truncate">{line}</span>;
  // Keep the match in view when it is far into a long line.
  const from = Math.max(0, at - 24);
  return (
    <span className="truncate">
      {from > 0 && "…"}{line.slice(from, at)}
      <mark className="rounded-sm bg-primary/30 text-foreground">{line.slice(at, at + query.length)}</mark>
      {line.slice(at + query.length)}
    </span>
  );
}
