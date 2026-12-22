import { useCallback, useEffect, useState } from "react";
import { ChevronDown, CloudDownload, FolderGit2, GitBranch, GitBranchPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act, open } from "./actions";
import { api, reason } from "./api";
import { filesChanged, loadSpaces, placeOf, useData } from "./data";
import { useLayout } from "./layout";
import type { Changes, CommitInfo } from "./types";
import { ago, Menu, type MenuItem } from "./ui";

/** The branch a folder is on, and the way to another one. */
export function BranchMenu({ space, repo, branch }: { space: string; repo: string; branch: Changes["branch"] }) {
  const [known, setKnown] = useState<{ branches: string[]; remote: string[]; trees: { path: string; branch: string }[] }>({ branches: [], remote: [], trees: [] });
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const spaces = useData((s) => s.spaces);
  const read = () => void act(api.branches(space, repo)).then((found) => found && setKnown(found));

  const go = async (name: string, create = false) => {
    if (name === branch?.name) return true;
    setBusy(true);
    const done = await act(api.switchBranch(space, repo, name, create).then(() => true));
    setBusy(false);
    if (!done) return false;
    toast.success(`${create ? "Made and opened" : "On"} ${name}`);
    filesChanged();
    void loadSpaces();
    return true;
  };
  const fetch = async () => {
    setBusy(true);
    if (await act(api.fetch(space, repo).then(() => true))) { toast.success("Up to date with the server"); filesChanged(); }
    setBusy(false);
  };
  const row = (hint?: string) => (name: string): MenuItem => {
    // Git has a branch open in one folder only.
    const tree = known.trees.find((one) => one.branch === name);
    const there = tree && placeOf(spaces, tree.path);
    return tree ? {
      label: name, hint: there ? "Opens its worktree" : `Open in ${tree.path}`, icon: <FolderGit2 />, disabled: !there,
      onSelect: () => useLayout.getState().setSpace(tree.path),
    } : { label: name, hint, checked: name === branch?.name, onSelect: () => void go(name) };
  };
  return (
    <>
      <Menu label="Branch" side="top" onOpen={read} className="w-72" items={[
        { label: "New branch", hint: "Starts here. Changes not committed come along", icon: <GitBranchPlus />, onSelect: () => setNaming(true) },
        { label: "Look for new commits", hint: "Changes no file here", icon: <CloudDownload />, onSelect: () => void fetch() },
        ...(known.branches.length ? [null, ...known.branches.map(row())] : []),
        ...(known.remote.length ? [null, ...known.remote.map(row("On the server"))] : []),
      ]}>
        <button type="button" disabled={busy} aria-label={`Branch: ${branch?.name ?? "none"}`}
          title={branch?.upstream ? `Follows ${branch.upstream}` : "Not on the server yet"}
          className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 text-left hover:bg-muted hover:text-foreground disabled:opacity-40 pointer-coarse:min-h-11">
          <GitBranch className="size-3.5 shrink-0" />
          <span className="truncate">{branch?.name ?? "No branch"}</span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
      </Menu>
      <NewBranch opened={naming} onClose={() => setNaming(false)} from={branch?.name ?? null} onName={(name) => go(name, true)} />
    </>
  );
}

function NewBranch({ opened, from, onName, onClose }: {
  opened: boolean; from: string | null; onName: (name: string) => Promise<boolean>; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (opened) setName(""); }, [opened]);
  return (
    <Dialog open={opened} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New branch</DialogTitle>
          <DialogDescription>It starts from {from ?? "this commit"}, with your changes that are not committed.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void onName(name.trim()).then((done) => { setBusy(false); if (done) onClose(); });
        }}>
          <label className="grid gap-1.5 text-body">Name
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus required placeholder="fix/login" spellCheck={false} />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const PAGE = 50;

/** The branch's commits, the newest first. */
export function History({ space, repo, branch }: { space: string; repo: string; branch: string }) {
  const stamp = useData((s) => s.stamp);
  const [found, setFound] = useState<{ commits: CommitInfo[]; more: boolean }>();
  const [error, setError] = useState("");
  const read = useCallback((from: CommitInfo[]) => api.commits(space, repo, from.length).then(
    (next) => { setFound({ commits: [...from, ...next], more: next.length === PAGE }); setError(""); },
    (caught) => setError(reason(caught)),
  ), [space, repo]);
  useEffect(() => { void read([]); }, [read, branch, stamp]);

  const show = async ({ id, subject }: CommitInfo) => {
    const changed = await act(api.commitFiles(space, repo, id));
    if (changed) open(space, { kind: "changes", ref: `commit:${id}`, turn: { ...changed, repo, title: subject } });
  };
  if (error) return <p role="alert" className="p-3 text-body text-destructive">{error}</p>;
  if (!found) return <p role="status" className="p-3 text-body text-muted-foreground">Reading the commits…</p>;
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto p-1.5" aria-label="Commits">
      {found.commits.map((commit) => (
        <li key={commit.id}>
          <button type="button" onClick={() => void show(commit)} title={commit.subject}
            className="flex w-full flex-col rounded-sm px-2 py-1.5 text-left hover:bg-muted">
            <span className="w-full truncate text-body">{commit.subject}</span>
            <span className="flex w-full items-center gap-1.5 text-label text-muted-foreground">
              <span className="font-mono text-micro">{commit.id.slice(0, 7)}</span>
              <span className="min-w-0 truncate">{commit.author}</span>
              <span className="shrink-0">{ago(commit.at)}</span>
              {!commit.pushed && <span className="ml-auto shrink-0 text-primary">Not pushed</span>}
            </span>
          </button>
        </li>
      ))}
      {!found.commits.length && <li className="p-2 text-body text-muted-foreground">No commits yet.</li>}
      {found.more && (
        <li><button type="button" onClick={() => void read(found.commits)}
          className="min-h-8 px-2 text-body text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">Show more</button></li>
      )}
    </ul>
  );
}
