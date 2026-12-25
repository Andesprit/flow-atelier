import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { create } from "zustand";
import { Folder, FolderGit2, FolderUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { act, addSpace, foundSpace, useLost } from "./actions";
import { api, reason } from "./api";
import { loadSpaces } from "./data";
import { useLayout } from "./layout";
import type { Space } from "./types";
import { fileName, folderOf } from "./ui";

const Settings = lazy(() => import("./Settings"));
const useSettings = create<{ shown: boolean }>(() => ({ shown: false }));
export const showSettings = () => useSettings.setState({ shown: true });

/** The settings of the workspace, read when they are first asked for. */
export function SettingsDialog() {
  const shown = useSettings((s) => s.shown);
  return shown && <Suspense fallback={null}><Settings onClose={() => useSettings.setState({ shown: false })} /></Suspense>;
}

/** Asks where a folder is now. One serves the whole page. */
export function LostDialog() {
  const path = useLost((s) => s.path);
  return <AddFolder opened={!!path} lost={path ?? undefined} onClose={() => useLost.setState({ path: null })} />;
}

/** Choose a folder of the computer Atelier runs on. It can be the new place of one that is `lost`. */
export function AddFolder({ opened, lost, onClose }: { opened: boolean; lost?: string; onClose: () => void }) {
  const [past, setPast] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState<Awaited<ReturnType<typeof api.folders>>>();
  const [error, setError] = useState("");
  const [address, setAddress] = useState("");
  const [cloning, setCloning] = useState(false);
  const [name, setName] = useState("");

  const go = (path: string, other?: string): Promise<void> => api.folders(path).then(
    (read) => { setAt(read); setTyped(read.path); setError(""); },
    (caught) => (other ? go(other) : setError(reason(caught))),
  );
  // The folder in the box is the one that counts, and the list follows it.
  const here = typed.trim().replace(/(.)\/+$/, "$1");
  useEffect(() => {
    if (!opened || !here || here === at?.path) return;
    let active = true;
    const timer = setTimeout(() => { api.folders(here).then((read) => { if (active) { setAt(read); setError(""); } }, () => {}); }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [opened, here, at?.path]);
  useEffect(() => {
    if (!opened) return;
    // One that got another name is most likely still there.
    void (lost ? go(folderOf(lost), "~") : go("~"));
    if (!lost) api.pastSpaces().then(setPast, () => {});
  }, [opened, lost]);

  const add = async (path: string, name?: string) => {
    if (!(await (lost ? foundSpace(lost, path) : addSpace(path, name)))) return;
    setName("");
    onClose();
  };
  const clone = async (event: FormEvent) => {
    event.preventDefault();
    setCloning(true);
    const made = await act(api.clone(address.trim(), here));
    setCloning(false);
    if (!made) return;
    setAddress("");
    await add(made.path);
  };
  const row = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-body hover:bg-muted pointer-coarse:min-h-11 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground";
  return (
    <Dialog open={opened} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{lost ? `Where is ${fileName(lost)} now?` : "Add a folder"}</DialogTitle>
          <DialogDescription>{lost ? `There is no folder at ${lost}. Its flows go on in the one you choose.`
            : "Agents and terminals you start in it can read and change its files."}</DialogDescription>
        </DialogHeader>
        {!lost && past.length > 0 && (
          <div>
            <p className="mb-1 text-label text-muted-foreground">Where you worked lately</p>
            <div className="flex flex-wrap gap-1.5">
              {past.slice(0, 8).map((path) => (
                <button key={path} type="button" title={path} onClick={() => void add(path)}
                  className="min-h-8 rounded-sm border border-border px-2.5 text-body hover:border-border-strong hover:bg-muted pointer-coarse:min-h-11">
                  {fileName(path)}{" "}
                  {past.some((other) => other !== path && fileName(other) === fileName(path)) && <span className="text-muted-foreground">in {fileName(folderOf(path))}</span>}
                </button>
              ))}
            </div>
          </div>
        )}
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void go(typed); }}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} onFocus={(e) => e.target.select()} aria-label="Folder" spellCheck={false} />
          <Button type="submit" size="sm" variant="outline" className="h-9">Go</Button>
        </form>
        {error && <p role="alert" className="text-body text-destructive">{error}</p>}
        <div className="h-64 overflow-y-auto rounded-sm border border-border p-1">
          {at?.parent && <button type="button" className={row} onClick={() => void go(at.parent!)}><FolderUp />Up one folder</button>}
          {at?.folders.map((folder) => (
            <button key={folder.path} type="button" className={row} onClick={() => void go(folder.path)}>
              {folder.git ? <FolderGit2 className="text-primary!" /> : <Folder />}
              <span className="truncate">{folder.name}</span>
            </button>
          ))}
          {at && !at.folders.length && <p className="p-2 text-body text-muted-foreground">No folders inside.</p>}
        </div>
        {!lost && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(here, name.trim()); }}>
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name of a new project here" required
            placeholder="Name of a new project" spellCheck={false} />
          <Button type="submit" size="sm" variant="outline" className="h-9" disabled={!here}>Create</Button>
        </form>}
        {!lost && <form className="flex gap-2" onSubmit={(e) => void clone(e)}>
          <Input value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Repository to clone here" required
            placeholder="Clone: owner/name, or an address" spellCheck={false} />
          <Button type="submit" size="sm" variant="outline" className="h-9" disabled={cloning || !here}>{cloning ? "Cloning…" : "Clone"}</Button>
        </form>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={!here} onClick={() => void add(here)}>
            <span className="max-w-52 truncate normal-case">{lost ? "It is" : "Add"} {fileName(here)}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Check a branch out in a folder of its own. */
export function NewWorktree({ space, onClose }: { space: Space | null; onClose: () => void }) {
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!space) return;
    setBranch("");
    api.branches(space.path).then((read) => {
      setKnown(read.branches);
      setBase(read.base ?? space.branch ?? "");
    }, () => {});
  }, [space]);
  const exists = known.includes(branch.trim());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!space) return;
    setBusy(true);
    const tree = await act(api.newWorktree(space.path, { branch: branch.trim(), base: exists ? undefined : base || undefined }));
    setBusy(false);
    if (!tree) return;
    await loadSpaces();
    useLayout.getState().setSpace(tree.path);
    onClose();
  };
  return (
    <Dialog open={!!space} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New worktree</DialogTitle>
          <DialogDescription>A second copy of {space?.name} on its own branch, so agents do not get in each other's way.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => void submit(e)}>
          <label className="grid gap-1.5 text-body">Branch
            <Input value={branch} onChange={(e) => setBranch(e.target.value)} list="work-branches" autoFocus required placeholder="fix/login" spellCheck={false} />
            <span className="text-label text-muted-foreground">{exists ? "This branch exists and is checked out as it is." : "A new branch, or one that exists."}</span>
          </label>
          {!exists && (
            <label className="grid gap-1.5 text-body">Start from
              <Input value={base} onChange={(e) => setBase(e.target.value)} list="work-branches" spellCheck={false} />
            </label>
          )}
          <datalist id="work-branches">{known.map((name) => <option key={name} value={name} />)}</datalist>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !branch.trim()}>{busy ? "Creating…" : "Create"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
